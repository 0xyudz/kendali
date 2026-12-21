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
  PendingActionDTO,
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
  reconcileAction,
  toPendingActionDTO,
  type PayPayload,
} from "./action-service";
import { readChainStateSafe, requireTreasury, toTreasuryDTO } from "./treasury-service";

export const PAYMENT_DESCRIPTION_MAX_BYTES = 140;
const PAYMENT_TTL_MS = 24 * 60 * 60 * 1000;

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
async function withPendingAction(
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
    const pendingAction = pendingActionDTO(reconciled);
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

export function pendingActionDTO(action: PreparedAction): PendingActionDTO | null {
  return toPendingActionDTO(action);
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
async function resolveActiveActionForPayment(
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
  const existing = await resolveActiveActionForPayment(treasury.id, payment.id, summary, null);
  if (existing.action) return existing.action;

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
    paymentId: payment.id,
    activeKey: `payment:${payment.id}`,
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
  const existing = await resolveActiveActionForPayment(treasury.id, payment.id, summary, agent.id);
  if (existing.action) return existing.action;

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
    paymentId: payment.id,
    activeKey: `payment:${payment.id}`,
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
