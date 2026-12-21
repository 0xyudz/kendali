import { randomBytes } from "node:crypto";
import type { Agent, Payment, PreparedAction, Treasury } from "@prisma/client";
import { isValidStellarAddress } from "@/domain/address";
import { DomainError } from "@/domain/errors";
import { parsePositiveStroops } from "@/domain/money";
import {
  evaluateAgentMandate,
  PAYMENT_SOURCE,
  PAYMENT_STATUS,
} from "@/domain/payment";
import {
  evaluatePayment,
  requiresOwnerApproval,
  type PolicyEvaluation,
  type PolicySnapshot,
} from "@/domain/policy";
import type {
  AgentProfileDTO,
  PaymentDTO,
  PaymentPolicySnapshotDTO,
  PaymentsPageData,
  PolicyDTO,
  PolicyPreviewDTO,
  PolicyViolationDTO,
  PreparedActionDTO,
} from "@/lib/dto";
import { explorerTxUrl } from "../config";
import { prisma } from "../db";
import { AppError, conflict, notFound, unprocessable } from "../http";
import {
  readAgentState,
  readPolicyState,
  toPolicyDTO,
  type OnchainAgent,
  type OnchainPolicy,
} from "../stellar/reads";
import { scAddress, scBytesHex, scI128, scString } from "../stellar/encoding";
import {
  markExpired,
  parsePayload,
  prepareAction,
  preparedActionToDTO,
  type PayPayload,
} from "./action-service";
import { readChainStateSafe, requireTreasury, toTreasuryDTO } from "./treasury-service";

export const PAYMENT_DESCRIPTION_MAX_BYTES = 140;
const PAYMENT_TTL_MS = 24 * 60 * 60 * 1000;

export type PaymentWithRelations = Payment & {
  agent?: { name: string } | null;
  receipt?: { id: string } | null;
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

export function policyDTOFromChain(
  policy: OnchainPolicy,
  paused: boolean,
  dailySpent: bigint,
): PolicyDTO {
  return toPolicyDTO(policy, paused, dailySpent);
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

  return {
    payments: rows.map(toPaymentDTO),
    policy: chain?.policy ?? null,
    chainError,
    balanceStroops: chain?.balanceStroops ?? null,
  };
}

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
  source?: "OWNER" | "AI";
}

export async function createOwnerPayment(
  ownerAddress: string,
  input: CreateOwnerPaymentInput,
): Promise<{ payment: PaymentDTO; idempotent: boolean }> {
  const treasury = await requireTreasury(ownerAddress);
  const fields = validatePaymentFields(input);
  const source = input.source === "AI" ? PAYMENT_SOURCE.AI : PAYMENT_SOURCE.OWNER;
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

function evaluateAgentForProposal(
  permission: OnchainAgent | null,
  spentToday: bigint,
  amount: bigint,
  needsOwnerApproval: boolean,
): { canSelfExecute: boolean; violations: PolicyViolationDTO[] } {
  if (!permission || !permission.active) {
    return {
      canSelfExecute: false,
      violations: [
        {
          code: "AGENT_INACTIVE_ONCHAIN",
          message: "The agent is not active on the treasury contract.",
        },
      ],
    };
  }
  const violations: PolicyViolationDTO[] = evaluateAgentMandate(
    {
      active: permission.active,
      canExecute: permission.canExecute,
      perTxLimit: permission.perTxLimit,
      dailyLimit: permission.dailyLimit,
      dailySpent: spentToday,
    },
    amount,
  ).map((violation) => ({ code: violation.code, message: violation.message }));

  if (needsOwnerApproval) {
    violations.push({
      code: "OWNER_APPROVAL_REQUIRED",
      message: "Amount is at or above the owner approval threshold.",
    });
  }
  return { canSelfExecute: violations.length === 0, violations };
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

async function expireIfNeeded(payment: Payment): Promise<Payment> {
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
): Promise<PreparedAction | null> {
  const actions = await prisma.preparedAction.findMany({
    where: {
      treasuryId,
      kind: "PAY",
      status: { in: ["PREPARED", "SUBMITTING", "SUBMITTED"] },
    },
    orderBy: { createdAt: "desc" },
  });
  for (const action of actions) {
    try {
      const payload = parsePayload<PayPayload>(action);
      if (payload.paymentId === paymentId) return action;
    } catch {
      // ignore malformed historical payloads
    }
  }
  return null;
}

async function resolveActiveActionForPayment(
  treasuryId: string,
  paymentId: string,
  summary: string,
): Promise<PreparedActionDTO | null> {
  const active = await findActivePaymentAction(treasuryId, paymentId);
  if (!active) return null;
  if (active.status === "PREPARED") {
    if (active.expiresAt.getTime() <= Date.now()) {
      await markExpired(active);
      return null;
    }
    return preparedActionToDTO(active, summary);
  }
  throw conflict(
    "PAYMENT_EXECUTION_PENDING",
    "A transaction for this payment has already been submitted and is waiting for ledger confirmation.",
  );
}

export async function prepareOwnerPaymentExecution(
  ownerAddress: string,
  paymentId: string,
): Promise<PreparedActionDTO> {
  const treasury = await requireTreasury(ownerAddress);
  const paymentRow = await prisma.payment.findFirst({
    where: { id: paymentId, treasuryId: treasury.id },
    include: { agent: { select: { name: true } }, receipt: { select: { id: true } } },
  });
  if (!paymentRow) {
    throw notFound("PAYMENT_NOT_FOUND", "This payment was not found.");
  }
  const payment = await expireIfNeeded(paymentRow);
  if (
    payment.status !== PAYMENT_STATUS.PENDING_APPROVAL &&
    payment.status !== PAYMENT_STATUS.APPROVED
  ) {
    throw conflict(
      "PAYMENT_NOT_EXECUTABLE",
      payment.status === PAYMENT_STATUS.EXPIRED
        ? "This payment proposal expired. Create a new proposal to pay it."
        : `This payment is ${payment.status.toLowerCase().replace(/_/g, " ")} and cannot be executed.`,
    );
  }

  const summary = `Pay ${payment.amount} ${payment.assetCode} to ${payment.recipient.slice(0, 6)}…${payment.recipient.slice(-4)}`;
  const existing = await resolveActiveActionForPayment(treasury.id, payment.id, summary);
  if (existing) return existing;

  const state = await readPolicyState({
    contractId: treasury.contractId,
    ownerAddress: treasury.ownerAddress,
  });
  const evaluation = evaluatePayment({
    policy: snapshotFromChain(state.policy, state.paused, state.dailySpent),
    recipient: payment.recipient,
    amount: BigInt(payment.amount),
  });
  if (!evaluation.allowed) {
    throw unprocessable(
      "PAYMENT_NOT_ALLOWED",
      evaluation.violations[0]?.message ?? "This payment no longer satisfies the spending policy.",
      { violations: evaluation.violations },
    );
  }

  const payload: PayPayload = {
    paymentId: payment.id,
    recipient: payment.recipient,
    amountStroops: payment.amount,
    description: payment.description,
    paymentRef: payment.onchainRef,
    executor: ownerAddress,
  };

  return prepareAction({
    kind: "PAY",
    ownerAddress,
    treasuryId: treasury.id,
    agentId: null,
    signerAddress: ownerAddress,
    contractId: treasury.contractId,
    method: "pay",
    args: [
      scAddress(ownerAddress),
      scAddress(payment.recipient),
      scI128(BigInt(payment.amount)),
      scString(payment.description),
      scBytesHex(payment.onchainRef),
    ],
    payload: payload as unknown as Record<string, unknown>,
    summary,
  });
}

export async function prepareAgentPaymentExecution(
  agent: Agent,
  treasury: Treasury,
  paymentId: string,
): Promise<PreparedActionDTO> {
  const paymentRow = await prisma.payment.findFirst({
    where: { id: paymentId, treasuryId: treasury.id, agentId: agent.id },
    include: { agent: { select: { name: true } }, receipt: { select: { id: true } } },
  });
  if (!paymentRow) {
    throw notFound("PAYMENT_NOT_FOUND", "This payment proposal was not found for this agent.");
  }
  const payment = await expireIfNeeded(paymentRow);
  if (payment.status === PAYMENT_STATUS.PENDING_APPROVAL) {
    throw conflict(
      "OWNER_APPROVAL_REQUIRED",
      "This proposal requires owner approval and cannot be executed by the agent.",
    );
  }
  if (payment.status !== PAYMENT_STATUS.APPROVED) {
    throw conflict(
      "PAYMENT_NOT_EXECUTABLE",
      `This payment is ${payment.status.toLowerCase().replace(/_/g, " ")} and cannot be executed.`,
    );
  }

  const summary = `Agent ${agent.name}: pay ${payment.amount} ${payment.assetCode}`;
  const existing = await resolveActiveActionForPayment(treasury.id, payment.id, summary);
  if (existing) return existing;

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

  const amount = BigInt(payment.amount);
  const evaluation = evaluatePayment({
    policy: snapshotFromChain(state.policy, state.paused, state.dailySpent),
    recipient: payment.recipient,
    amount,
  });
  const agentEvaluation = evaluateAgentForProposal(
    agentState.permission,
    agentState.spentToday,
    amount,
    requiresOwnerApproval(state.policy, amount),
  );

  const violations: PolicyViolationDTO[] = [
    ...evaluation.violations.map((v) => ({ code: v.code, message: v.message })),
    ...agentEvaluation.violations,
  ];
  if (!agentEvaluation.canSelfExecute || violations.length > 0) {
    throw unprocessable(
      "AGENT_NOT_AUTHORIZED",
      violations[0]?.message ?? "The agent is not authorized to execute this payment on-chain.",
      { violations },
    );
  }

  const payload: PayPayload = {
    paymentId: payment.id,
    recipient: payment.recipient,
    amountStroops: payment.amount,
    description: payment.description,
    paymentRef: payment.onchainRef,
    executor: agent.stellarAddress,
  };

  return prepareAction({
    kind: "PAY",
    ownerAddress: treasury.ownerAddress,
    treasuryId: treasury.id,
    agentId: agent.id,
    signerAddress: agent.stellarAddress,
    contractId: treasury.contractId,
    method: "pay",
    args: [
      scAddress(agent.stellarAddress),
      scAddress(payment.recipient),
      scI128(amount),
      scString(payment.description),
      scBytesHex(payment.onchainRef),
    ],
    payload: payload as unknown as Record<string, unknown>,
    summary,
  });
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
  return toPaymentDTO(row);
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
    const active = await findActivePaymentAction(treasury.id, payment.id);
    if (active && active.status === "PREPARED") {
      await tx.preparedAction.updateMany({
        where: { id: active.id, status: "PREPARED" },
        data: { status: "EXPIRED", error: "Payment was rejected by the owner." },
      });
    }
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
  return rows.map(toPaymentDTO);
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
  if (fresh.status !== row.status) {
    return getAgentPayment(agentId, treasuryId, paymentId);
  }
  return toPaymentDTO(row);
}

export async function buildAgentProfile(agent: Agent): Promise<AgentProfileDTO> {
  const treasury = await prisma.treasury.findUniqueOrThrow({ where: { id: agent.treasuryId } });
  const [{ chain, chainError }, agentState] = await Promise.all([
    readChainStateSafe(treasury),
    (async () => {
      try {
        return {
          state: await readAgentState(
            { contractId: treasury.contractId, ownerAddress: treasury.ownerAddress },
            agent.stellarAddress,
          ),
          error: null as string | null,
        };
      } catch (error) {
        return {
          state: null,
          error:
            error instanceof AppError
              ? error.message
              : "Could not read the agent mandate from the Stellar network.",
        };
      }
    })(),
  ]);

  return {
    agent: {
      id: agent.id,
      name: agent.name,
      stellarAddress: agent.stellarAddress,
      status: agent.status as AgentProfileDTO["agent"]["status"],
      perTxLimitStroops: agent.perTxLimit,
      dailyLimitStroops: agent.dailyLimit,
      canExecute: agent.canExecute,
      lastUsedAt: agent.lastUsedAt?.toISOString() ?? null,
      activatedAt: agent.activatedAt?.toISOString() ?? null,
      revokedAt: agent.revokedAt?.toISOString() ?? null,
      txHash: agent.txHash,
      createdAt: agent.createdAt.toISOString(),
      explorerUrl: agent.txHash ? explorerTxUrl(agent.txHash) : null,
      onchain: agentState.state?.permission
        ? {
            active: agentState.state.permission.active,
            canExecute: agentState.state.permission.canExecute,
            perTxLimitStroops: agentState.state.permission.perTxLimit.toString(),
            dailyLimitStroops: agentState.state.permission.dailyLimit.toString(),
            spentTodayStroops: agentState.state.spentToday.toString(),
          }
        : null,
    },
    treasury: toTreasuryDTO(treasury),
    chain,
    chainError,
    onchainAgent: agentState.state?.permission
      ? {
          active: agentState.state.permission.active,
          canExecute: agentState.state.permission.canExecute,
          perTxLimitStroops: agentState.state.permission.perTxLimit.toString(),
          dailyLimitStroops: agentState.state.permission.dailyLimit.toString(),
          spentTodayStroops: agentState.state.spentToday.toString(),
        }
      : null,
    onchainAgentError: agentState.error,
  };
}
