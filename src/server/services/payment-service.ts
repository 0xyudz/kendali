import { randomBytes } from "node:crypto";
import type { Agent, Payment, Treasury } from "@prisma/client";
import { isValidStellarAddress } from "@/domain/address";
import { DomainError } from "@/domain/errors";
import { parsePositiveStroops } from "@/domain/money";
import { PAYMENT_SOURCE, PAYMENT_STATUS } from "@/domain/payment";
import { evaluatePayment } from "@/domain/policy";
import type {
  PaymentDTO,
  PaymentPolicySnapshotDTO,
  PolicyPreviewDTO,
} from "@/lib/dto";
import { prisma } from "../db";
import { conflict, notFound, unprocessable } from "../http";
import { readAgentState, readPolicyState, toPolicyDTO } from "../stellar/reads";
import { reconcileAction } from "./action-service";
import { evaluateAgentForProposal } from "./payment-execution";
import {
  expireIfNeeded,
  expireStalePayments,
  findActivePaymentAction,
  previewToDTO,
  snapshotFromChain,
  toPaymentDTO,
  withPendingAction,
  type PaymentWithRelations,
} from "./payment-queries";
import { requireTreasury } from "./treasury-service";

/**
 * Payment proposal lifecycle: creating, previewing and rejecting proposals.
 * Transaction preparation lives in `payment-execution.ts`; read helpers live in
 * `payment-queries.ts`.
 */
export { getPaymentsPageData } from "./payment-queries";
export { prepareAgentPaymentExecution, prepareOwnerPaymentExecution } from "./payment-execution";

export const PAYMENT_DESCRIPTION_MAX_BYTES = 140;
const PAYMENT_TTL_MS = 24 * 60 * 60 * 1000;

function validatePaymentFields(input: {
  recipient: string;
  amount: string;
  description: string;
  invoiceReference?: string | null;
}): {
  recipient: string;
  amount: bigint;
  description: string;
  invoiceReference: string | null;
} {
  const recipient = input.recipient.trim();
  if (!isValidStellarAddress(recipient)) {
    throw new DomainError("INVALID_ADDRESS", "Enter a valid Stellar recipient address.");
  }
  const amount = parsePositiveStroops(input.amount);
  const description = input.description.trim();
  if (description.length === 0) {
    throw new DomainError("INVALID_DESCRIPTION", "Add a short description for this payment.");
  }
  if (Buffer.byteLength(description, "utf8") > PAYMENT_DESCRIPTION_MAX_BYTES) {
    throw new DomainError(
      "INVALID_DESCRIPTION",
      `Descriptions must be ${PAYMENT_DESCRIPTION_MAX_BYTES} bytes or fewer.`,
    );
  }
  let invoiceReference: string | null = null;
  if (input.invoiceReference != null && input.invoiceReference.trim().length > 0) {
    invoiceReference = input.invoiceReference.trim();
    if (invoiceReference.length > 120) {
      throw new DomainError(
        "INVALID_INVOICE_REFERENCE",
        "Invoice references must be 120 characters or fewer.",
      );
    }
  }
  return { recipient, amount, description, invoiceReference };
}

function scopedIdempotencyKey(treasuryId: string, key?: string | null): string | null {
  if (!key) return null;
  const trimmed = key.trim();
  if (trimmed.length === 0) return null;
  if (trimmed.length > 100) {
    throw new DomainError("INVALID_IDEMPOTENCY_KEY", "Idempotency keys must be 100 characters or fewer.");
  }
  return `${treasuryId}:${trimmed}`;
}

async function findByIdempotencyKey(scopedKey: string | null): Promise<PaymentWithRelations | null> {
  if (!scopedKey) return null;
  return prisma.payment.findUnique({
    where: { idempotencyKey: scopedKey },
    include: { agent: { select: { name: true } }, receipt: { select: { id: true } } },
  });
}

function assertSameProposal(
  existing: Payment,
  expected: { recipient: string; amount: bigint; description: string },
): void {
  if (
    existing.recipient !== expected.recipient ||
    existing.amount !== expected.amount.toString() ||
    existing.description !== expected.description
  ) {
    throw conflict(
      "IDEMPOTENCY_KEY_REUSED",
      "This idempotency key was already used for a different payment.",
    );
  }
}

export async function previewPayment(
  ownerAddress: string,
  recipientInput: string,
  amountInput: string,
): Promise<{ preview: PolicyPreviewDTO; recipient: string; amountStroops: string }> {
  const treasury = await requireTreasury(ownerAddress);
  const recipient = recipientInput.trim();
  if (!isValidStellarAddress(recipient)) {
    throw new DomainError("INVALID_ADDRESS", "Enter a valid Stellar recipient address.");
  }
  const amount = parsePositiveStroops(amountInput);
  const state = await readPolicyState({
    contractId: treasury.contractId,
    ownerAddress: treasury.ownerAddress,
  });
  const snapshot = snapshotFromChain(state.policy, state.paused, state.dailySpent);
  const evaluation = evaluatePayment({ policy: snapshot, recipient, amount });
  return {
    preview: previewToDTO(evaluation, toPolicyDTO(state.policy, state.paused, state.dailySpent)),
    recipient,
    amountStroops: amount.toString(),
  };
}

export interface CreateOwnerPaymentInput {
  recipient: string;
  amount: string;
  description: string;
  invoiceReference?: string | null;
  idempotencyKey?: string | null;
}

/**
 * Source is never taken from the request body. It is chosen by which server
 * entrypoint handled the proposal: the manual form or the AI assistant.
 */
type ProposalSource = "OWNER" | "AI";

async function createProposal(
  ownerAddress: string,
  input: CreateOwnerPaymentInput,
  source: ProposalSource,
): Promise<{ payment: PaymentDTO; idempotent: boolean }> {
  const treasury = await requireTreasury(ownerAddress);
  const fields = validatePaymentFields(input);
  const scopedKey = scopedIdempotencyKey(treasury.id, input.idempotencyKey);

  const existing = await findByIdempotencyKey(scopedKey);
  if (existing) {
    if (existing.treasuryId !== treasury.id) {
      throw conflict("IDEMPOTENCY_KEY_REUSED", "This idempotency key was already used.");
    }
    assertSameProposal(existing, fields);
    return { payment: toPaymentDTO(existing), idempotent: true };
  }

  const state = await readPolicyState({
    contractId: treasury.contractId,
    ownerAddress: treasury.ownerAddress,
  });
  const policyDTO = toPolicyDTO(state.policy, state.paused, state.dailySpent);
  const snapshot = snapshotFromChain(state.policy, state.paused, state.dailySpent);
  const evaluation = evaluatePayment({
    policy: snapshot,
    recipient: fields.recipient,
    amount: fields.amount,
  });
  if (!evaluation.allowed) {
    throw unprocessable(
      "PAYMENT_NOT_ALLOWED",
      evaluation.violations[0]?.message ?? "This payment does not satisfy the spending policy.",
      { violations: evaluation.violations },
    );
  }

  const status =
    source === PAYMENT_SOURCE.AI || evaluation.requiresOwnerApproval
      ? PAYMENT_STATUS.PENDING_APPROVAL
      : PAYMENT_STATUS.APPROVED;
  const snapshotDTO: PaymentPolicySnapshotDTO = {
    policy: policyDTO,
    allowed: evaluation.allowed,
    requiresOwnerApproval: evaluation.requiresOwnerApproval,
    violations: [],
    remainingTodayStroops: evaluation.remainingToday.toString(),
    hourUtc: evaluation.hourUtc,
    evaluatedAt: new Date().toISOString(),
    agentCanSelfExecute: null,
    agentViolations: [],
  };

  const payment = await prisma.payment.create({
    data: {
      treasuryId: treasury.id,
      onchainRef: randomBytes(32).toString("hex"),
      recipient: fields.recipient,
      amount: fields.amount.toString(),
      assetCode: treasury.assetCode,
      description: fields.description,
      status,
      source,
      createdByAddress: ownerAddress,
      idempotencyKey: scopedKey,
      invoiceReference: fields.invoiceReference,
      policySnapshot: JSON.stringify(snapshotDTO),
      expiresAt: new Date(Date.now() + PAYMENT_TTL_MS),
    },
    include: { agent: { select: { name: true } }, receipt: { select: { id: true } } },
  });

  return { payment: toPaymentDTO(payment), idempotent: false };
}

/**
 * Creates a proposal from the manual payment form. The proposal is recorded as
 * owner-sourced; below the approval threshold it is approved immediately.
 */
export async function createOwnerPayment(
  ownerAddress: string,
  input: CreateOwnerPaymentInput,
): Promise<{ payment: PaymentDTO; idempotent: boolean }> {
  return createProposal(ownerAddress, input, "OWNER");
}

/**
 * Creates a proposal that originated from an AI invoice extraction. It always
 * starts as PENDING_APPROVAL regardless of the amount, because AI output is
 * untrusted and must never self-approve.
 */
export async function createAssistantPayment(
  ownerAddress: string,
  input: CreateOwnerPaymentInput,
): Promise<{ payment: PaymentDTO; idempotent: boolean }> {
  return createProposal(ownerAddress, input, "AI");
}

export interface CreateAgentProposalInput {
  recipient: string;
  amount: string;
  description: string;
  invoiceReference?: string | null;
  idempotencyKey?: string | null;
}

export async function createAgentProposal(
  agent: Agent,
  treasury: Treasury,
  input: CreateAgentProposalInput,
): Promise<{ payment: PaymentDTO; idempotent: boolean }> {
  const fields = validatePaymentFields(input);
  const scopedKey = scopedIdempotencyKey(treasury.id, input.idempotencyKey);

  const existing = await findByIdempotencyKey(scopedKey);
  if (existing) {
    if (existing.treasuryId !== treasury.id || existing.agentId !== agent.id) {
      throw conflict("IDEMPOTENCY_KEY_REUSED", "This idempotency key was already used.");
    }
    assertSameProposal(existing, fields);
    return { payment: toPaymentDTO(existing), idempotent: true };
  }

  const [state, agentState] = await Promise.all([
    readPolicyState({
      contractId: treasury.contractId,
      ownerAddress: treasury.ownerAddress,
    }),
    readAgentState(
      { contractId: treasury.contractId, ownerAddress: treasury.ownerAddress },
      agent.stellarAddress,
    ),
  ]);

  const policyDTO = toPolicyDTO(state.policy, state.paused, state.dailySpent);
  const snapshot = snapshotFromChain(state.policy, state.paused, state.dailySpent);
  const evaluation = evaluatePayment({
    policy: snapshot,
    recipient: fields.recipient,
    amount: fields.amount,
  });
  if (!evaluation.allowed) {
    throw unprocessable(
      "PAYMENT_NOT_ALLOWED",
      evaluation.violations[0]?.message ?? "This payment does not satisfy the spending policy.",
      { violations: evaluation.violations },
    );
  }

  const agentEvaluation = evaluateAgentForProposal(
    agentState.permission,
    agentState.spentToday,
    fields.amount,
    evaluation.requiresOwnerApproval,
  );
  const status = agentEvaluation.canSelfExecute
    ? PAYMENT_STATUS.APPROVED
    : PAYMENT_STATUS.PENDING_APPROVAL;

  const snapshotDTO: PaymentPolicySnapshotDTO = {
    policy: policyDTO,
    allowed: evaluation.allowed,
    requiresOwnerApproval: evaluation.requiresOwnerApproval,
    violations: [],
    remainingTodayStroops: evaluation.remainingToday.toString(),
    hourUtc: evaluation.hourUtc,
    evaluatedAt: new Date().toISOString(),
    agentCanSelfExecute: agentEvaluation.canSelfExecute,
    agentViolations: agentEvaluation.violations,
  };

  const payment = await prisma.payment.create({
    data: {
      treasuryId: treasury.id,
      onchainRef: randomBytes(32).toString("hex"),
      recipient: fields.recipient,
      amount: fields.amount.toString(),
      assetCode: treasury.assetCode,
      description: fields.description,
      status,
      source: PAYMENT_SOURCE.AGENT,
      createdByAddress: agent.stellarAddress,
      agentId: agent.id,
      idempotencyKey: scopedKey,
      invoiceReference: fields.invoiceReference,
      policySnapshot: JSON.stringify(snapshotDTO),
      expiresAt: new Date(Date.now() + PAYMENT_TTL_MS),
    },
    include: { agent: { select: { name: true } }, receipt: { select: { id: true } } },
  });

  return { payment: toPaymentDTO(payment), idempotent: false };
}

export async function getOwnerPaymentDTO(
  ownerAddress: string,
  paymentId: string,
): Promise<PaymentDTO> {
  const treasury = await requireTreasury(ownerAddress);
  const row = await prisma.payment.findFirst({
    where: { id: paymentId, treasuryId: treasury.id },
    include: { agent: { select: { name: true } }, receipt: { select: { id: true } } },
  });
  if (!row) {
    throw notFound("PAYMENT_NOT_FOUND", "This payment was not found.");
  }
  return withPendingAction(row, treasury.id);
}

export async function rejectPayment(
  ownerAddress: string,
  paymentId: string,
  reason?: string | null,
): Promise<PaymentDTO> {
  const treasury = await requireTreasury(ownerAddress);
  const payment = await prisma.payment.findFirst({
    where: { id: paymentId, treasuryId: treasury.id },
  });
  if (!payment) {
    throw notFound("PAYMENT_NOT_FOUND", "This payment was not found.");
  }
  if (
    payment.status !== PAYMENT_STATUS.PENDING_APPROVAL &&
    payment.status !== PAYMENT_STATUS.APPROVED
  ) {
    throw conflict(
      "PAYMENT_NOT_REJECTABLE",
      `This payment is ${payment.status.toLowerCase().replace(/_/g, " ")} and can no longer be rejected.`,
    );
  }

  // A transaction that is already broadcasting cannot be cancelled locally: the
  // chain decides. Refuse the rejection instead of leaving a REJECTED row that
  // a confirmed transaction would then contradict.
  const active = await findActivePaymentAction(treasury.id, payment.id);
  if (active) {
    const reconciled = await reconcileAction(active);
    if (reconciled.status === "SUBMITTING" || reconciled.status === "SUBMITTED") {
      throw conflict(
        "PAYMENT_EXECUTION_PENDING",
        "A transaction for this payment has already been submitted and is waiting for ledger confirmation. It can no longer be rejected.",
      );
    }
    if (reconciled.status === "CONFIRMED") {
      throw conflict(
        "PAYMENT_NOT_REJECTABLE",
        "This payment was already confirmed on-chain and can no longer be rejected.",
      );
    }
  }

  const trimmed = reason?.trim();
  const failureReason = trimmed && trimmed.length > 0 ? trimmed.slice(0, 300) : "Rejected by owner";

  const updated = await prisma.$transaction(async (tx) => {
    const changed = await tx.payment.updateMany({
      where: { id: payment.id, status: { in: [PAYMENT_STATUS.PENDING_APPROVAL, PAYMENT_STATUS.APPROVED] } },
      data: { status: PAYMENT_STATUS.REJECTED, failureReason },
    });
    if (changed.count === 0) {
      throw conflict("PAYMENT_NOT_REJECTABLE", "This payment changed status and can no longer be rejected.");
    }
    // Any prepared (not yet submitted) transaction for this payment is
    // cancelled inside the same transaction and releases its claim.
    await tx.preparedAction.updateMany({
      where: {
        treasuryId: treasury.id,
        paymentId: payment.id,
        kind: "PAY",
        status: "PREPARED",
      },
      data: {
        status: "EXPIRED",
        activeKey: null,
        error: "Payment was rejected by the owner.",
      },
    });
    return tx.payment.findUniqueOrThrow({
      where: { id: payment.id },
      include: { agent: { select: { name: true } }, receipt: { select: { id: true } } },
    });
  });

  return toPaymentDTO(updated);
}

export async function getAgentPayments(
  agentId: string,
  treasuryId: string,
): Promise<PaymentDTO[]> {
  await expireStalePayments(treasuryId);
  const rows = await prisma.payment.findMany({
    where: { treasuryId, agentId },
    orderBy: { createdAt: "desc" },
    take: 100,
    include: { agent: { select: { name: true } }, receipt: { select: { id: true } } },
  });
  return Promise.all(rows.map((row) => withPendingAction(row, treasuryId)));
}

export async function getAgentPayment(
  agentId: string,
  treasuryId: string,
  paymentId: string,
): Promise<PaymentDTO> {
  const row = await prisma.payment.findFirst({
    where: { id: paymentId, treasuryId, agentId },
    include: { agent: { select: { name: true } }, receipt: { select: { id: true } } },
  });
  if (!row) {
    throw notFound("PAYMENT_NOT_FOUND", "This payment proposal was not found for this agent.");
  }
  const fresh = await expireIfNeeded(row);
  return withPendingAction({ ...row, status: fresh.status }, treasuryId);
}
