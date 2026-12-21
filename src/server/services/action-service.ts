import type { PreparedAction } from "@prisma/client";
import { Prisma as PrismaNamespace } from "@prisma/client";
import { xdr } from "@stellar/stellar-sdk";
import { evaluatePayment } from "@/domain/policy";
import { sleep } from "@/lib/async";
import type {
  ActionResultDTO,
  AllocationRuleDTO,
  PendingActionDTO,
  PreparedActionDTO,
} from "@/lib/dto";
import { explorerTxUrl, getConfig } from "../config";
import { prisma } from "../db";
import { AppError, badRequest, conflict, notFound } from "../http";
import {
  failureReasonFromResult,
  failureReasonFromSendError,
  getRpcAccount,
  getRpcServer,
  networkPassphrase,
  parseSignedTransaction,
  prepareContractCall,
  rpcUnavailable,
  verifySignature,
  type PreparedContractCall,
} from "../stellar/client";
import {
  getTreasuryForOwner,
  getTreasuryFromFactory,
  readAllocationRules,
  readPolicyState,
} from "../stellar/reads";
import { applyConfirmedEffects } from "./action-effects";
import {
  contractKindForAction,
  parsePayload,
  type ActionKind,
  type CreateTreasuryPayload,
  type ExecuteAllocationPayload,
  type PayPayload,
} from "./action-payloads";

export { contractKindForAction, parsePayload };
export type {
  ActionKind,
  ClearAllocationRulesPayload,
  CreateTreasuryPayload,
  DepositPayload,
  ExecuteAllocationPayload,
  PayPayload,
  RemoveAgentPayload,
  RenewTtlPayload,
  SetAgentPayload,
  SetAllocationRulesPayload,
  SetPausedPayload,
  UpdatePolicyPayload,
  WithdrawPayload,
} from "./action-payloads";

export interface PrepareActionParams {
  kind: ActionKind;
  ownerAddress: string;
  treasuryId: string | null;
  agentId: string | null;
  signerAddress: string;
  contractId: string;
  method: string;
  args: xdr.ScVal[];
  payload: Record<string, unknown>;
  summary?: string;
  /** Set for PAY actions so the action can be found by payment without scanning payloads. */
  paymentId?: string | null;
  /**
   * Single-flight claim key (`payment:<id>`, `treasury:<owner>`,
   * `allocation:<treasuryId>`). The unique index on PreparedAction.activeKey
   * guarantees only one active action per key even under concurrent requests.
   * Every terminal transition must clear it.
   */
  activeKey?: string | null;
  /**
   * Pre-built transaction to persist instead of building one from
   * `method`/`args`. Used when the transaction is not a plain contract call,
   * such as a `restoreFootprint` operation.
   */
  prepared?: PreparedContractCall;
}

export function isUniqueConstraintError(error: unknown): boolean {
  return (
    error instanceof PrismaNamespace.PrismaClientKnownRequestError && error.code === "P2002"
  );
}

/**
 * Resolves a leftover claim holder before a new action is prepared. A stale
 * PREPARED action is expired (releasing the claim); an action that is still
 * in flight keeps the claim and blocks the caller.
 */
async function assertClaimAvailable(activeKey: string): Promise<void> {
  const existing = await prisma.preparedAction.findUnique({ where: { activeKey } });
  if (!existing) return;
  const resolved = await reconcileAction(existing);
  if (
    resolved.status === "PREPARED" ||
    resolved.status === "SUBMITTING" ||
    resolved.status === "SUBMITTED"
  ) {
    throw conflict(
      "ACTION_IN_PROGRESS",
      "Another transaction for this item is already waiting for a signature or ledger confirmation. Complete it, or wait for it to expire.",
    );
  }
}

export async function prepareAction(params: PrepareActionParams): Promise<PreparedActionDTO> {
  const activeKey = params.activeKey ?? null;
  if (activeKey) {
    await assertClaimAvailable(activeKey);
  }

  const prepared =
    params.prepared ??
    (await prepareContractCall({
      sourceAddress: params.signerAddress,
      contractId: params.contractId,
      method: params.method,
      args: params.args,
      kind: contractKindForAction(params.kind),
    }));

  let action: PreparedAction;
  try {
    action = await prisma.preparedAction.create({
      data: {
        treasuryId: params.treasuryId,
        ownerAddress: params.ownerAddress,
        agentId: params.agentId,
        kind: params.kind,
        paymentId: params.paymentId ?? null,
        activeKey,
        payload: JSON.stringify(params.payload),
        xdr: prepared.xdr,
        hash: prepared.hash,
        network: getConfig().stellar.network,
        status: "PREPARED",
        expiresAt: prepared.expiresAt,
      },
    });
  } catch (error) {
    if (isUniqueConstraintError(error)) {
      throw conflict(
        "ACTION_IN_PROGRESS",
        "Another transaction for this item was prepared at the same time. Refresh and try again.",
      );
    }
    throw error;
  }

  return {
    actionId: action.id,
    kind: params.kind,
    hash: action.hash,
    xdr: action.xdr,
    expiresAt: action.expiresAt.toISOString(),
    networkPassphrase: networkPassphrase(),
    summary: params.summary,
  };
}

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

/**
 * Finds the in-flight action of a kind for an owner (optionally scoped to one
 * treasury) and reconciles it with the network, so a page reload shows the real
 * outcome instead of a stale pending row.
 */
export async function findPendingAction(params: {
  ownerAddress: string;
  kind: ActionKind;
  treasuryId?: string | null;
}): Promise<PendingActionDTO | null> {
  const active = await prisma.preparedAction.findFirst({
    where: {
      ownerAddress: params.ownerAddress,
      kind: params.kind,
      status: { in: ["PREPARED", "SUBMITTING", "SUBMITTED"] },
      ...(params.treasuryId !== undefined ? { treasuryId: params.treasuryId } : {}),
    },
    orderBy: { createdAt: "desc" },
  });
  if (!active) return null;

  let resolved: PreparedAction = active;
  try {
    resolved = await reconcileAction(active);
  } catch (error) {
    // A confirmed deployment whose treasury address cannot be indexed yet stays
    // in SUBMITTED; the page still shows it so the owner can reconcile again.
    console.error("[kendali] failed to reconcile a pending action:", error);
  }
  return toPendingActionDTO(resolved);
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

export async function getActionForOwner(
  actionId: string,
  ownerAddress: string,
): Promise<PreparedAction> {
  const action = await prisma.preparedAction.findFirst({
    where: { id: actionId, ownerAddress },
  });
  if (!action) {
    throw notFound("ACTION_NOT_FOUND", "This prepared action was not found.");
  }
  return action;
}

export async function getActionForAgent(
  actionId: string,
  agentId: string,
): Promise<PreparedAction> {
  const action = await prisma.preparedAction.findFirst({
    where: { id: actionId, agentId },
  });
  if (!action) {
    throw notFound("ACTION_NOT_FOUND", "This prepared action was not found.");
  }
  return action;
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

async function expirePrepared(action: PreparedAction): Promise<PreparedAction> {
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

async function finalizeConfirmedWithResult(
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

async function finalizeConfirmed(action: PreparedAction, ledger: number): Promise<PreparedAction> {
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

async function preSubmitGuard(action: PreparedAction): Promise<PreparedAction | null> {
  const kind = action.kind as ActionKind;
  const payload = parsePayload<Record<string, unknown>>(action);

  if (kind === "PAY") {
    const p = payload as unknown as PayPayload;
    const payment = await prisma.payment.findUnique({ where: { id: p.paymentId } });
    if (!payment) {
      return finalizeFailedFromPrepared(action, "The payment for this action no longer exists.");
    }
    if (payment.status !== "PENDING_APPROVAL" && payment.status !== "APPROVED") {
      return finalizeFailedFromPrepared(
        action,
        `This payment can no longer be executed (current status: ${payment.status}).`,
      );
    }
    if (payment.expiresAt && payment.expiresAt.getTime() <= Date.now()) {
      await prisma.payment.updateMany({
        where: { id: payment.id, status: { in: ["PENDING_APPROVAL", "APPROVED"] } },
        data: { status: "EXPIRED", failureReason: "Payment proposal expired." },
      });
      return finalizeFailedFromPrepared(action, "This payment proposal has expired.");
    }
    // Re-check the live on-chain policy right before broadcasting: the policy,
    // pause flag or daily spend may have changed while the action waited for a
    // signature. The contract enforces this too; failing early gives a clear
    // reason and avoids a wasted network fee.
    const treasury = await prisma.treasury.findUnique({
      where: { id: action.treasuryId as string },
    });
    if (!treasury) {
      return finalizeFailedFromPrepared(action, "The treasury for this action no longer exists.");
    }
    const state = await readPolicyState(treasury);
    const evaluation = evaluatePayment({
      policy: {
        perTxLimit: state.policy.perTxLimit,
        dailyLimit: state.policy.dailyLimit,
        approvalThreshold: state.policy.approvalThreshold,
        startHour: state.policy.startHour,
        endHour: state.policy.endHour,
        allowedRecipients: state.policy.allowedRecipients,
        active: state.policy.active,
        paused: state.paused,
        dailySpent: state.dailySpent,
      },
      recipient: payment.recipient,
      amount: BigInt(payment.amount),
    });
    if (!evaluation.allowed) {
      return finalizeFailedFromPrepared(
        action,
        evaluation.violations[0]?.message ??
          "This payment no longer satisfies the on-chain spending policy.",
      );
    }
    // An agent action must still be inside the live on-chain mandate.
    if (action.agentId) {
      const agent = await prisma.agent.findUnique({ where: { id: action.agentId } });
      if (!agent || agent.status !== "ACTIVE") {
        return finalizeFailedFromPrepared(
          action,
          "The agent is no longer active. Ask the owner to reactivate it before executing.",
        );
      }
    }
  }

  if (kind === "EXECUTE_ALLOCATION") {
    const p = payload as unknown as ExecuteAllocationPayload;
    const treasury = await prisma.treasury.findUnique({
      where: { id: action.treasuryId as string },
    });
    if (!treasury) {
      return finalizeFailedFromPrepared(action, "The treasury for this action no longer exists.");
    }
    const currentRules = await readAllocationRules(treasury);
    const normalize = (rules: AllocationRuleDTO[]) =>
      JSON.stringify(
        [...rules]
          .map((r) => ({ label: r.label, destination: r.destination, bps: r.bps }))
          .sort((a, b) => a.destination.localeCompare(b.destination)),
      );
    if (normalize(currentRules) !== normalize(p.rules)) {
      return finalizeFailedFromPrepared(
        action,
        "The on-chain allocation rules changed after this transaction was prepared. Prepare the allocation again.",
      );
    }
  }

  return null;
}

async function finalizeFailedFromPrepared(action: PreparedAction, reason: string): Promise<PreparedAction> {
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

export interface SubmitActionOptions {
  expectedSigner: string;
}

/**
 * Submits a wallet-signed prepared action. The signed envelope must match the
 * stored transaction hash exactly and carry a valid signature from the
 * expected signer. Effects are applied once, only after ledger confirmation.
 */
export async function submitAction(
  actionInput: PreparedAction,
  signedXdr: string,
  options: SubmitActionOptions,
): Promise<ActionResultDTO> {
  let action = actionInput;

  if (action.status === "CONFIRMED" || action.status === "FAILED" || action.status === "EXPIRED") {
    return toActionResult(action);
  }

  if (action.status === "SUBMITTING" || action.status === "SUBMITTED") {
    action = await reconcileAction(action);
    if (action.status !== "PREPARED") {
      return toActionResult(action);
    }
  }

  if (action.expiresAt.getTime() <= Date.now()) {
    action = await expirePrepared(action);
    return toActionResult(action);
  }

  const parsed = parseSignedTransaction(signedXdr);
  const hashHex = Buffer.from(parsed.hash()).toString("hex");
  if (hashHex !== action.hash) {
    throw badRequest(
      "TRANSACTION_MISMATCH",
      "The signed transaction does not match the prepared action. Prepare the action again.",
    );
  }
  if (!verifySignature(parsed, options.expectedSigner)) {
    throw new AppError(
      401,
      "INVALID_SIGNATURE",
      "The transaction was not signed by the expected Stellar account for this network.",
    );
  }

  const blocked = await preSubmitGuard(action);
  if (blocked) {
    return toActionResult(blocked);
  }

  const claimed = await prisma.preparedAction.updateMany({
    where: { id: action.id, status: "PREPARED" },
    data: { status: "SUBMITTING", submittedAt: new Date(), txHash: action.hash, error: null },
  });
  if (claimed.count === 0) {
    const current = await getActionById(action.id);
    const reconciled = await reconcileAction(current);
    return toActionResult(reconciled);
  }

  let sendResponse;
  try {
    sendResponse = await getRpcServer().sendTransaction(parsed);
  } catch (error) {
    await prisma.preparedAction.updateMany({
      where: { id: action.id, status: "SUBMITTING" },
      data: {
        status: "PREPARED",
        submittedAt: null,
        txHash: null,
        error: "Network error while submitting. Sign and submit again.",
      },
    });
    throw rpcUnavailable(error);
  }

  if (sendResponse.status === "ERROR") {
    const reason = failureReasonFromSendError(sendResponse, contractKindForAction(action.kind as ActionKind));
    const failed = await finalizeFailed(action, reason);
    return toActionResult(failed);
  }

  if (sendResponse.status === "TRY_AGAIN_LATER") {
    await prisma.preparedAction.updateMany({
      where: { id: action.id, status: "SUBMITTING" },
      data: {
        status: "PREPARED",
        submittedAt: null,
        txHash: null,
        error: "The network is busy. Please sign and submit again.",
      },
    });
    throw new AppError(
      503,
      "NETWORK_BUSY",
      "The Stellar network is busy right now. Please sign and submit again in a few seconds.",
    );
  }

  // PENDING or DUPLICATE: the transaction is known to the network.
  await onSubmitted(action);

  for (let attempt = 0; attempt < 4; attempt += 1) {
    if (attempt > 0) await sleep(900);
    try {
      const txResult = await getRpcServer().getTransaction(action.hash);
      if (txResult.status === "SUCCESS") {
        const finalized = await finalizeConfirmedWithResult(action, txResult.ledger);
        return toActionResult(finalized.action, {
          ledger: txResult.ledger,
          result: finalized.result,
        });
      }
      if (txResult.status === "FAILED") {
        const reason = failureReasonFromResult(
          txResult,
          contractKindForAction(action.kind as ActionKind),
        );
        const failed = await finalizeFailed(action, reason);
        return toActionResult(failed);
      }
    } catch {
      break;
    }
  }

  const current = await getActionById(action.id);
  return toActionResult(current);
}

async function onSubmitted(action: PreparedAction): Promise<void> {
  const now = new Date();
  await prisma.$transaction(async (tx) => {
    const updated = await tx.preparedAction.updateMany({
      where: { id: action.id, status: "SUBMITTING" },
      data: { status: "SUBMITTED", submittedAt: now, txHash: action.hash },
    });
    if (updated.count === 0) return;

    const kind = action.kind as ActionKind;
    const payload = parsePayload<Record<string, unknown>>(action);
    if (kind === "PAY") {
      const p = payload as unknown as PayPayload;
      const payment = await tx.payment.findUnique({ where: { id: p.paymentId } });
      if (payment && (payment.status === "PENDING_APPROVAL" || payment.status === "APPROVED")) {
        await tx.payment.update({
          where: { id: payment.id },
          data: {
            status: "SUBMITTED",
            submittedAt: now,
            approvedAt: payment.approvedAt ?? now,
          },
        });
      }
    } else if (kind === "EXECUTE_ALLOCATION") {
      const p = payload as unknown as ExecuteAllocationPayload;
      await tx.allocationRun.updateMany({
        where: { id: p.runId, status: "PENDING" },
        data: { status: "SUBMITTED", txHash: action.hash },
      });
    }
  });
}

export async function reconcileAndDescribe(action: PreparedAction): Promise<ActionResultDTO> {
  const reconciled = await reconcileAction(action);
  return toActionResult(reconciled);
}
