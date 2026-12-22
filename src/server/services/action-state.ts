import type { PreparedAction } from "@prisma/client";
import type { ActionResultDTO, PendingActionDTO, PreparedActionDTO } from "@/lib/dto";
import { explorerTxUrl, getConfig } from "../config";
import { prisma } from "../db";
import { AppError, notFound } from "../http";
import {
  failureReasonFromResult,
  getRpcAccount,
  getRpcServer,
  networkPassphrase,
} from "../stellar/client";
import { getTreasuryForOwner, getTreasuryFromFactory } from "../stellar/reads";
import { applyConfirmedEffects } from "./action-effects";
import {
  contractKindForAction,
  parsePayload,
  type ActionKind,
  type CreateTreasuryPayload,
  type ExecuteAllocationPayload,
  type PayPayload,
} from "./action-payloads";

/**
 * Action state machine: reads an action, reconciles it against the network and
 * applies its effects exactly once when it reaches a terminal status. Every
 * transition is guarded by the stored status, so calling these repeatedly is
 * safe.
 */

export function preparedActionToDTO(action: PreparedAction, summary?: string): PreparedActionDTO {
  return {
    actionId: action.id,
    kind: action.kind as ActionKind,
    hash: action.hash,
    xdr: action.xdr,
    expiresAt: action.expiresAt.toISOString(),
    networkPassphrase: networkPassphrase(),
    summary,
  };
}

/**
 * Describes an action that has not reached a terminal status yet, so a page can
 * offer "Resume signing" (PREPARED) or "Reconcile" (SUBMITTING / SUBMITTED)
 * instead of leaving the owner blocked by the single-flight claim.
 */
export function toPendingActionDTO(action: PreparedAction): PendingActionDTO | null {
  if (
    action.status !== "PREPARED" &&
    action.status !== "SUBMITTING" &&
    action.status !== "SUBMITTED"
  ) {
    return null;
  }
  return {
    actionId: action.id,
    hash: action.hash,
    xdr: action.xdr,
    status: action.status,
    expiresAt: action.expiresAt.toISOString(),
    networkPassphrase: networkPassphrase(),
    preparedBy: action.agentId ? "AGENT" : "OWNER",
  };
}

export function toActionResult(
  action: PreparedAction,
  extra: { ledger?: number | null; result?: Record<string, unknown> | null } = {},
): ActionResultDTO {
  const confirmed = action.status === "CONFIRMED";
  let stored: Record<string, unknown> | null = null;
  if (action.result) {
    try {
      stored = JSON.parse(action.result) as Record<string, unknown>;
    } catch {
      stored = null;
    }
  }
  return {
    id: action.id,
    kind: action.kind as ActionKind,
    status: action.status as ActionResultDTO["status"],
    hash: action.hash,
    txHash: action.txHash,
    error: action.error,
    explorerUrl: confirmed ? explorerTxUrl(action.hash) : null,
    expiresAt: action.expiresAt.toISOString(),
    ledger: extra.ledger ?? null,
    result: extra.result ?? stored,
  };
}

export async function getActionById(actionId: string): Promise<PreparedAction> {
  const action = await prisma.preparedAction.findUnique({ where: { id: actionId } });
  if (!action) {
    throw notFound("ACTION_NOT_FOUND", "This prepared action was not found.");
  }
  return action;
}

/**
 * Reconciles an action with the chain. Safe to call repeatedly; all state
 * transitions are guarded so confirmed effects are applied exactly once.
 */
export async function reconcileAction(action: PreparedAction): Promise<PreparedAction> {
  const now = Date.now();

  if (action.status === "PREPARED" && action.expiresAt.getTime() <= now) {
    return expirePrepared(action);
  }

  if (action.status !== "SUBMITTING" && action.status !== "SUBMITTED") {
    return action;
  }

  let result;
  try {
    result = await getRpcServer().getTransaction(action.hash);
  } catch {
    return action;
  }

  if (result.status === "SUCCESS") {
    return finalizeConfirmed(action, result.ledger);
  }
  if (result.status === "FAILED") {
    return finalizeFailed(
      action,
      failureReasonFromResult(result, contractKindForAction(action.kind as ActionKind)),
    );
  }

  // NOT_FOUND
  const submittedAt = action.submittedAt?.getTime() ?? action.createdAt.getTime();
  if (action.status === "SUBMITTING" && now - submittedAt > 45_000) {
    await prisma.preparedAction.updateMany({
      where: { id: action.id, status: "SUBMITTING" },
      data: {
        status: "PREPARED",
        submittedAt: null,
        txHash: null,
        error: "The previous submission did not reach the network. Sign and submit again.",
      },
    });
    return getActionById(action.id);
  }
  if (action.status === "SUBMITTED" && now > action.expiresAt.getTime() + 30_000) {
    return finalizeFailed(action, "The transaction expired before it was included in a ledger.");
  }
  return action;
}

/**
 * Expires a PREPARED action, but only after checking the network for its hash.
 * A transaction can be submitted by another tab or retry path while this row
 * still reads PREPARED; expiring it blindly would hide a confirmed payment.
 */
type RpcTransactionLookup = Awaited<
  ReturnType<ReturnType<typeof getRpcServer>["getTransaction"]>
>;

export async function expirePrepared(action: PreparedAction): Promise<PreparedAction> {
  let onchain: RpcTransactionLookup | null = null;
  try {
    onchain = await getRpcServer().getTransaction(action.hash);
  } catch {
    onchain = null;
  }
  if (onchain?.status === "SUCCESS") {
    return finalizeConfirmed(action, onchain.ledger);
  }
  if (onchain?.status === "FAILED") {
    return finalizeFailed(
      action,
      failureReasonFromResult(onchain, contractKindForAction(action.kind as ActionKind)),
    );
  }
  return markExpired(action);
}

export async function markExpired(action: PreparedAction): Promise<PreparedAction> {
  const changed = await prisma.preparedAction.updateMany({
    where: { id: action.id, status: "PREPARED" },
    data: {
      status: "EXPIRED",
      activeKey: null,
      error: "The prepared transaction expired before it was signed and submitted.",
    },
  });
  if (changed.count > 0) {
    const kind = action.kind as ActionKind;
    const payload = parsePayload<Record<string, unknown>>(action);
    if (kind === "EXECUTE_ALLOCATION") {
      const run = payload as unknown as ExecuteAllocationPayload;
      await prisma.allocationRun.updateMany({
        where: { id: run.runId, status: { in: ["PENDING", "SUBMITTED"] } },
        data: {
          status: "FAILED",
          failureReason: "The prepared transaction expired before it was signed.",
        },
      });
    }
    // A PAY action that expires leaves the payment proposal untouched: the
    // owner can prepare a fresh execution while the payment is still open.
  }
  return getActionById(action.id);
}

interface FinalizeResult {
  action: PreparedAction;
  result: Record<string, unknown> | null;
}

export async function finalizeConfirmedWithResult(
  action: PreparedAction,
  ledger: number,
): Promise<FinalizeResult> {
  const kind = action.kind as ActionKind;
  const payload = parsePayload<Record<string, unknown>>(action);

  let createContractId: string | null = null;
  if (kind === "CREATE_TREASURY") {
    const createPayload = payload as unknown as CreateTreasuryPayload;
    const account = await getRpcAccount(action.ownerAddress);
    const factoryContractId = getConfig().stellar.factoryContractId;
    let contractId = await getTreasuryFromFactory(account, factoryContractId, createPayload.salt);
    if (!contractId) {
      // The new factory also indexes owner -> treasury, which works even if
      // the salt lookup is unavailable.
      contractId = await getTreasuryForOwner(account, factoryContractId, action.ownerAddress);
    }
    if (!contractId) {
      throw new AppError(
        502,
        "TREASURY_NOT_INDEXED",
        "The deployment is confirmed but the factory has not returned the treasury address yet. Refresh in a moment.",
      );
    }
    const existing = await prisma.treasury.findUnique({
      where: { ownerAddress: action.ownerAddress },
    });
    if (existing && existing.contractId !== contractId) {
      const failed = await finalizeFailed(
        action,
        "A different treasury already exists for this owner. This deployment was not recorded.",
      );
      return { action: failed, result: null };
    }
    createContractId = contractId;
  }

  // Only one treasury may exist per owner. The factory enforces this on-chain
  // for new deployments; this claim also blocks a concurrent second deployment
  // that was prepared before the first one confirmed.
  const treasuryClaimKey =
    kind === "CREATE_TREASURY" ? `treasury:${action.ownerAddress}` : null;

  let effectResult: Record<string, unknown> | null = null;
  await prisma.$transaction(async (tx) => {
    // PREPARED is included because `expirePrepared` checks the network first: a
    // transaction submitted by another tab or retry path can be confirmed while
    // this row still reads PREPARED. The guarded update keeps effects one-shot.
    const claimed = await tx.preparedAction.updateMany({
      where: { id: action.id, status: { in: ["PREPARED", "SUBMITTING", "SUBMITTED"] } },
      data: {
        status: "CONFIRMED",
        confirmedAt: new Date(),
        txHash: action.hash,
        activeKey: null,
        error: null,
      },
    });
    if (claimed.count === 0) return;

    if (treasuryClaimKey) {
      // Another action may still hold the owner claim; it will fail to record
      // its treasury when it confirms (contract rejects the duplicate anyway).
      await tx.preparedAction.updateMany({
        where: { activeKey: treasuryClaimKey, id: { not: action.id }, status: "PREPARED" },
        data: { status: "EXPIRED", activeKey: null, error: "A treasury was already deployed for this owner." },
      });
    }

    effectResult = await applyConfirmedEffects(
      tx,
      action,
      kind,
      payload,
      ledger,
      createContractId,
    );
    if (effectResult) {
      // Persist the effect so a later poll of this action returns the same
      // result as the submit response (the UI reads it to describe the outcome).
      await tx.preparedAction.update({
        where: { id: action.id },
        data: { result: JSON.stringify(effectResult) },
      });
    }
  });

  const updated = await getActionById(action.id);
  return { action: updated, result: effectResult };
}

async function finalizeConfirmed(
  action: PreparedAction,
  ledger: number,
): Promise<PreparedAction> {
  const finalized = await finalizeConfirmedWithResult(action, ledger);
  return finalized.action;
}

export async function finalizeFailed(
  action: PreparedAction,
  reason: string,
): Promise<PreparedAction> {
  // PREPARED is included for the same reason as in `finalizeConfirmedWithResult`:
  // the network may report a transaction for a row that is still PREPARED.
  const changed = await prisma.preparedAction.updateMany({
    where: { id: action.id, status: { in: ["PREPARED", "SUBMITTING", "SUBMITTED"] } },
    data: { status: "FAILED", activeKey: null, error: reason },
  });
  if (changed.count > 0) {
    const kind = action.kind as ActionKind;
    const payload = parsePayload<Record<string, unknown>>(action);
    await prisma.$transaction(async (tx) => {
      if (kind === "PAY") {
        const pay = payload as unknown as PayPayload;
        await tx.payment.updateMany({
          where: {
            id: pay.paymentId,
            status: { in: ["PENDING_APPROVAL", "APPROVED", "SUBMITTED"] },
          },
          data: { status: "FAILED", failureReason: reason, txHash: action.hash },
        });
      } else if (kind === "EXECUTE_ALLOCATION") {
        const run = payload as unknown as ExecuteAllocationPayload;
        await tx.allocationRun.updateMany({
          where: { id: run.runId, status: { in: ["PENDING", "SUBMITTED"] } },
          data: { status: "FAILED", failureReason: reason, txHash: action.hash },
        });
      }
    });
  }
  return getActionById(action.id);
}

export async function finalizeFailedFromPrepared(
  action: PreparedAction,
  reason: string,
): Promise<PreparedAction> {
  const now = new Date();
  await prisma.$transaction(async (tx) => {
    const claimed = await tx.preparedAction.updateMany({
      where: { id: action.id, status: "PREPARED" },
      data: { status: "FAILED", activeKey: null, error: reason, submittedAt: now, txHash: action.hash },
    });
    if (claimed.count === 0) return;
    const kind = action.kind as ActionKind;
    const payload = parsePayload<Record<string, unknown>>(action);
    if (kind === "PAY") {
      const p = payload as unknown as PayPayload;
      await tx.payment.updateMany({
        where: { id: p.paymentId, status: { in: ["PENDING_APPROVAL", "APPROVED"] } },
        data: { status: "FAILED", failureReason: reason },
      });
    } else if (kind === "EXECUTE_ALLOCATION") {
      const p = payload as unknown as ExecuteAllocationPayload;
      await tx.allocationRun.updateMany({
        where: { id: p.runId, status: "PENDING" },
        data: { status: "FAILED", failureReason: reason },
      });
    }
  });
  return getActionById(action.id);
}
