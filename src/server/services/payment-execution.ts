import type { Agent, Treasury } from "@prisma/client";
import { evaluateAgentMandate, PAYMENT_STATUS } from "@/domain/payment";
import { evaluatePayment, requiresOwnerApproval } from "@/domain/policy";
import type { PolicyViolationDTO, PreparedActionDTO } from "@/lib/dto";
import { prisma } from "../db";
import { conflict, notFound, unprocessable } from "../http";
import { readAgentState, readPolicyState, type OnchainAgent } from "../stellar/reads";
import { scAddress, scBytesHex, scI128, scString } from "../stellar/encoding";
import { prepareAction, type PayPayload } from "./action-service";
import {
  expireIfNeeded,
  resolveActiveActionForPayment,
  snapshotFromChain,
} from "./payment-queries";
import { requireTreasury } from "./treasury-service";

/**
 * Turns an already-approved payment proposal into a wallet-signed `pay`
 * transaction. Policy and agent mandates are re-read from the chain here, so a
 * proposal created earlier can never execute under stale limits.
 */

export function evaluateAgentForProposal(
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
