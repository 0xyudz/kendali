import type { Payment, PreparedAction } from "@prisma/client";
import { PAYMENT_STATUS } from "@/domain/payment";
import type { PolicyEvaluation, PolicySnapshot } from "@/domain/policy";
import type {
  PaymentDTO,
  PaymentPolicySnapshotDTO,
  PaymentsPageData,
  PendingActionDTO,
  PolicyDTO,
  PolicyPreviewDTO,
  PreparedActionDTO,
} from "@/lib/dto";
import { explorerTxUrl } from "../config";
import { prisma } from "../db";
import { conflict } from "../http";
import type { OnchainPolicy } from "../stellar/reads";
import {
  markExpired,
  parsePayload,
  preparedActionToDTO,
  reconcileAction,
  toPendingActionDTO,
  type PayPayload,
} from "./action-service";
import { readChainStateSafe } from "./treasury-service";

/**
 * Read-side helpers for payment proposals: mapping rows to DTOs, expiring stale
 * proposals, and resolving the in-flight PAY action that blocks or resumes one.
 */
export type PaymentWithRelations = Payment & {
  agent?: { name: string } | null;
  receipt?: { id: string } | null;
  /** Active PAY action for this payment, resolved by the caller when needed. */
  pendingAction?: PendingActionDTO | null;
};

export function snapshotFromChain(
  policy: OnchainPolicy,
  paused: boolean,
  dailySpent: bigint,
): PolicySnapshot {
  return {
    perTxLimit: policy.perTxLimit,
    dailyLimit: policy.dailyLimit,
    approvalThreshold: policy.approvalThreshold,
    startHour: policy.startHour,
    endHour: policy.endHour,
    allowedRecipients: policy.allowedRecipients,
    active: policy.active,
    paused,
    dailySpent,
  };
}

export function previewToDTO(evaluation: PolicyEvaluation, policy: PolicyDTO): PolicyPreviewDTO {
  return {
    allowed: evaluation.allowed,
    violations: evaluation.violations.map((v) => ({ code: v.code, message: v.message })),
    requiresOwnerApproval: evaluation.requiresOwnerApproval,
    remainingTodayStroops: evaluation.remainingToday.toString(),
    hourUtc: evaluation.hourUtc,
    policy,
  };
}

function parseSnapshot(raw: string | null): PaymentPolicySnapshotDTO | null {
  if (!raw) return null;
  try {
    return JSON.parse(raw) as PaymentPolicySnapshotDTO;
  } catch {
    return null;
  }
}

export function toPaymentDTO(row: PaymentWithRelations): PaymentDTO {
  return {
    id: row.id,
    recipient: row.recipient,
    amountStroops: row.amount,
    assetCode: row.assetCode,
    description: row.description,
    status: row.status as PaymentDTO["status"],
    source: row.source as PaymentDTO["source"],
    createdByAddress: row.createdByAddress,
    agentId: row.agentId,
    agentName: row.agent?.name ?? null,
    invoiceReference: row.invoiceReference,
    txHash: row.txHash,
    failureReason: row.failureReason,
    approvedAt: row.approvedAt?.toISOString() ?? null,
    submittedAt: row.submittedAt?.toISOString() ?? null,
    executedAt: row.executedAt?.toISOString() ?? null,
    expiresAt: row.expiresAt?.toISOString() ?? null,
    createdAt: row.createdAt.toISOString(),
    explorerUrl: row.txHash ? explorerTxUrl(row.txHash) : null,
    receiptId: row.receipt?.id ?? null,
    policySnapshot: parseSnapshot(row.policySnapshot),
    pendingAction: row.pendingAction ?? null,
  };
}

export async function expireStalePayments(treasuryId: string): Promise<number> {
  const result = await prisma.payment.updateMany({
    where: {
      treasuryId,
      status: { in: [PAYMENT_STATUS.PENDING_APPROVAL, PAYMENT_STATUS.APPROVED] },
      expiresAt: { lte: new Date() },
    },
    data: {
      status: PAYMENT_STATUS.EXPIRED,
      failureReason: "Payment proposal expired before execution.",
    },
  });
  return result.count;
}

export async function getPaymentsPageData(ownerAddress: string): Promise<PaymentsPageData> {
  const treasury = await prisma.treasury.findUnique({ where: { ownerAddress } });
  if (!treasury) {
    return { payments: [], policy: null, chainError: null, balanceStroops: null };
  }

  await expireStalePayments(treasury.id);

  const [{ chain, chainError }, rows] = await Promise.all([
    readChainStateSafe(treasury),
    prisma.payment.findMany({
      where: { treasuryId: treasury.id },
      orderBy: { createdAt: "desc" },
      take: 100,
      include: {
        agent: { select: { name: true } },
        receipt: { select: { id: true } },
      },
    }),
  ]);

  // Resolve in-flight PAY actions for the proposals on this page. A SUBMITTED
  // action is reconciled against the network so a reload after a lost response
  // shows the real outcome instead of a proposal stuck in "pending".
  const payments = await Promise.all(
    rows.map((row) => withPendingAction(row, treasury.id)),
  );

  return {
    payments,
    policy: chain?.policy ?? null,
    chainError,
    balanceStroops: chain?.balanceStroops ?? null,
  };
}

/**
 * Attaches the in-flight PAY action (if any) to a payment row, reconciling it
 * against the network first. When reconciliation moves the payment to a
 * terminal status, the refreshed row is returned so the caller never reports a
 * stale "pending" state. Failures degrade to the stored row: a page must still
 * render when RPC is unreachable.
 */
export async function withPendingAction(
  row: PaymentWithRelations,
  treasuryId: string,
): Promise<PaymentDTO> {
  if (
    row.status !== "PENDING_APPROVAL" &&
    row.status !== "APPROVED" &&
    row.status !== "SUBMITTED"
  ) {
    return toPaymentDTO(row);
  }
  try {
    const active = await findActivePaymentAction(treasuryId, row.id);
    if (!active) return toPaymentDTO(row);
    const reconciled = await reconcileAction(active);
    const pendingAction = toPendingActionDTO(reconciled);
    if (!pendingAction) {
      const refreshed = await prisma.payment.findUnique({
        where: { id: row.id },
        include: { agent: { select: { name: true } }, receipt: { select: { id: true } } },
      });
      return refreshed ? toPaymentDTO(refreshed) : toPaymentDTO(row);
    }
    return toPaymentDTO({ ...row, pendingAction });
  } catch {
    return toPaymentDTO(row);
  }
}

export async function expireIfNeeded(payment: Payment): Promise<Payment> {
  if (
    (payment.status === PAYMENT_STATUS.PENDING_APPROVAL || payment.status === PAYMENT_STATUS.APPROVED) &&
    payment.expiresAt &&
    payment.expiresAt.getTime() <= Date.now()
  ) {
    await prisma.payment.updateMany({
      where: { id: payment.id, status: payment.status },
      data: {
        status: PAYMENT_STATUS.EXPIRED,
        failureReason: "Payment proposal expired before execution.",
      },
    });
    return { ...payment, status: PAYMENT_STATUS.EXPIRED };
  }
  return payment;
}

export async function findActivePaymentAction(
  treasuryId: string,
  paymentId: string,
  options: { agentId?: string | null } = {},
): Promise<PreparedAction | null> {
  const agentFilter = options.agentId !== undefined ? { agentId: options.agentId } : {};
  const active = await prisma.preparedAction.findFirst({
    where: {
      treasuryId,
      paymentId,
      kind: "PAY",
      status: { in: ["PREPARED", "SUBMITTING", "SUBMITTED"] },
      ...agentFilter,
    },
    orderBy: { createdAt: "desc" },
  });
  if (active) return active;
  // Legacy rows created before `paymentId` was stored on the action.
  const legacy = await prisma.preparedAction.findMany({
    where: {
      treasuryId,
      paymentId: null,
      kind: "PAY",
      status: { in: ["PREPARED", "SUBMITTING", "SUBMITTED"] },
      ...agentFilter,
    },
    orderBy: { createdAt: "desc" },
    take: 25,
  });
  for (const action of legacy) {
    try {
      const payload = parsePayload<PayPayload>(action);
      if (payload.paymentId === paymentId) {
        await prisma.preparedAction.update({
          where: { id: action.id },
          data: { paymentId },
        });
        return action;
      }
    } catch {
      // ignore malformed historical payloads
    }
  }
  return null;
}

/**
 * Resolves the action currently blocking or resuming a payment. A PREPARED
 * action is returned for signing; a SUBMITTING/SUBMITTED action is reconciled
 * against the network first so a confirmed payment is never reported as
 * "pending" forever.
 *
 * The action is scoped to the signer that is asking: a transaction prepared for
 * the agent's key can never be signed by the owner's wallet (and the reverse),
 * so an in-flight action held by the other signer is reported as a conflict
 * instead of being handed back to be signed with the wrong key.
 */
export async function resolveActiveActionForPayment(
  treasuryId: string,
  paymentId: string,
  summary: string,
  signerAgentId: string | null,
): Promise<{ action: PreparedActionDTO | null; reconciled: PreparedAction | null }> {
  const active = await findActivePaymentAction(treasuryId, paymentId, {
    agentId: signerAgentId,
  });
  if (!active) {
    const otherSigner = await findActivePaymentAction(treasuryId, paymentId);
    if (otherSigner) {
      throw conflict(
        "PAYMENT_ACTION_OTHER_SIGNER",
        otherSigner.agentId
          ? "The agent already prepared a transaction for this payment and must submit it. The owner cannot sign it."
          : "The owner already prepared a transaction for this payment and must submit it. The agent cannot sign it.",
      );
    }
    return { action: null, reconciled: null };
  }

  const reconciled = await reconcileAction(active);
  if (reconciled.status === "CONFIRMED" || reconciled.status === "FAILED") {
    throw conflict(
      "PAYMENT_ACTION_SETTLED",
      reconciled.status === "CONFIRMED"
        ? "A transaction for this payment was already confirmed on-chain. Refresh to see its final status."
        : `The previous execution attempt failed: ${reconciled.error ?? "unknown error"}. Refresh and try again.`,
    );
  }
  if (reconciled.status === "SUBMITTING" || reconciled.status === "SUBMITTED") {
    throw conflict(
      "PAYMENT_EXECUTION_PENDING",
      "A transaction for this payment has already been submitted and is waiting for ledger confirmation. Refresh in a moment or use Reconcile.",
    );
  }
  if (reconciled.status === "PREPARED") {
    if (reconciled.expiresAt.getTime() <= Date.now()) {
      await markExpired(reconciled);
      return { action: null, reconciled: null };
    }
    return { action: preparedActionToDTO(reconciled, summary), reconciled };
  }
  return { action: null, reconciled: null };
}
