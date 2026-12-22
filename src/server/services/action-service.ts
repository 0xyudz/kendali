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
import { getConfig } from "../config";
import { prisma } from "../db";
import { AppError, badRequest, conflict, notFound } from "../http";
import {
  failureReasonFromResult,
  failureReasonFromSendError,
  getRpcServer,
  networkPassphrase,
  parseSignedTransaction,
  prepareContractCall,
  rpcUnavailable,
  verifySignature,
  type PreparedContractCall,
} from "../stellar/client";
import { readAllocationRules, readPolicyState } from "../stellar/reads";
import {
  contractKindForAction,
  parsePayload,
  type ActionKind,
  type ExecuteAllocationPayload,
  type PayPayload,
} from "./action-payloads";
import {
  expirePrepared,
  finalizeConfirmedWithResult,
  finalizeFailed,
  finalizeFailedFromPrepared,
  getActionById,
  reconcileAction,
  toActionResult,
  toPendingActionDTO,
} from "./action-state";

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
export {
  getActionById,
  markExpired,
  preparedActionToDTO,
  reconcileAction,
  toActionResult,
  toPendingActionDTO,
} from "./action-state";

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

function isUniqueConstraintError(error: unknown): boolean {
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

/**
 * Re-checks everything the contract will check right before broadcasting, so a
 * policy change or an edited rule set produces a clear reason instead of a
 * wasted network fee. Returns the failed action when the submission must not
 * happen, or null when it may proceed.
 */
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
    // signature.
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
