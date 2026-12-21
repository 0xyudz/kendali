import type { PreparedAction, Prisma, Treasury } from "@prisma/client";
import { getConfig } from "../config";
import { AppError } from "../http";
import type {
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

/**
 * Applies the database effects of an action that has just been confirmed
 * on-chain. Every handler runs inside the caller's transaction, which has
 * already claimed the action row, so effects are applied exactly once.
 *
 * Handlers receive the already-resolved treasury and never touch the network.
 */

interface EffectContext {
  tx: Prisma.TransactionClient;
  action: PreparedAction;
  payload: Record<string, unknown>;
  ledger: number;
  now: Date;
  treasury: Treasury;
}

type EffectHandler = (ctx: EffectContext) => Promise<Record<string, unknown>>;

async function nextPolicyVersion(
  tx: Prisma.TransactionClient,
  treasuryId: string,
): Promise<number> {
  const aggregate = await tx.policyVersion.aggregate({
    where: { treasuryId },
    _max: { version: true },
  });
  return (aggregate._max.version ?? 0) + 1;
}

async function nextRuleSetVersion(
  tx: Prisma.TransactionClient,
  treasuryId: string,
): Promise<number> {
  const aggregate = await tx.allocationRuleSet.aggregate({
    where: { treasuryId },
    _max: { version: true },
  });
  return (aggregate._max.version ?? 0) + 1;
}

/** Records a zero-value audit activity for an owner-initiated configuration change. */
async function recordOwnerActivity(
  ctx: EffectContext,
  type: string,
  metadata: Record<string, unknown>,
): Promise<string> {
  const activity = await ctx.tx.activity.create({
    data: {
      treasuryId: ctx.treasury.id,
      type,
      amount: "0",
      assetCode: ctx.treasury.assetCode,
      counterparty: ctx.action.ownerAddress,
      txHash: ctx.action.hash,
      status: "CONFIRMED",
      metadata: JSON.stringify(metadata),
    },
  });
  return activity.id;
}

async function applyDeposit(ctx: EffectContext): Promise<Record<string, unknown>> {
  const p = ctx.payload as unknown as DepositPayload;
  const { tx, action, treasury } = ctx;
  const activity = await tx.activity.create({
    data: {
      treasuryId: treasury.id,
      type: "DEPOSIT",
      amount: p.amountStroops,
      assetCode: treasury.assetCode,
      counterparty: action.ownerAddress,
      txHash: action.hash,
      status: "CONFIRMED",
      metadata: JSON.stringify({ from: action.ownerAddress }),
    },
  });
  const receipt = await tx.receipt.create({
    data: {
      treasuryId: treasury.id,
      activityId: activity.id,
      txHash: action.hash,
      ledger: ctx.ledger,
      sender: action.ownerAddress,
      recipient: treasury.contractId,
      amount: p.amountStroops,
      assetCode: treasury.assetCode,
      memo: "Treasury deposit",
      status: "CONFIRMED",
      metadata: JSON.stringify({ kind: "DEPOSIT" }),
    },
  });
  return { receiptId: receipt.id, activityId: activity.id };
}

async function applyWithdraw(ctx: EffectContext): Promise<Record<string, unknown>> {
  const p = ctx.payload as unknown as WithdrawPayload;
  const { tx, action, treasury } = ctx;
  const activity = await tx.activity.create({
    data: {
      treasuryId: treasury.id,
      type: "WITHDRAWAL",
      amount: p.amountStroops,
      assetCode: treasury.assetCode,
      counterparty: p.to,
      txHash: action.hash,
      status: "CONFIRMED",
      metadata: JSON.stringify({ to: p.to }),
    },
  });
  const receipt = await tx.receipt.create({
    data: {
      treasuryId: treasury.id,
      activityId: activity.id,
      txHash: action.hash,
      ledger: ctx.ledger,
      sender: treasury.contractId,
      recipient: p.to,
      amount: p.amountStroops,
      assetCode: treasury.assetCode,
      memo: "Owner withdrawal",
      status: "CONFIRMED",
      metadata: JSON.stringify({ kind: "WITHDRAWAL" }),
    },
  });
  return { receiptId: receipt.id, activityId: activity.id };
}

async function applyPay(ctx: EffectContext): Promise<Record<string, unknown>> {
  const p = ctx.payload as unknown as PayPayload;
  const { tx, action, treasury, now } = ctx;
  const payment = await tx.payment.findUnique({ where: { id: p.paymentId } });
  if (!payment) {
    throw new AppError(500, "PAYMENT_MISSING", "The payment for this action no longer exists.");
  }
  const existingReceipt = await tx.receipt.findUnique({ where: { paymentId: payment.id } });
  if (payment.status === "CONFIRMED" && existingReceipt) {
    return { receiptId: existingReceipt.id, paymentId: payment.id };
  }

  // A payment rejected or expired locally must never be resurrected by a
  // transaction that was already in flight. The chain still moved funds, so
  // the receipt is recorded, but the proposal keeps its terminal status.
  if (payment.status === "REJECTED" || payment.status === "EXPIRED") {
    const activity = await tx.activity.create({
      data: {
        treasuryId: treasury.id,
        type: "PAYMENT",
        amount: p.amountStroops,
        assetCode: treasury.assetCode,
        counterparty: p.recipient,
        txHash: action.hash,
        status: "CONFIRMED",
        metadata: JSON.stringify({
          paymentId: payment.id,
          description: p.description,
          source: payment.source,
          agentId: payment.agentId,
          localStatus: payment.status,
        }),
      },
    });
    const receipt = await tx.receipt.create({
      data: {
        treasuryId: treasury.id,
        activityId: activity.id,
        paymentId: payment.id,
        txHash: action.hash,
        ledger: ctx.ledger,
        sender: treasury.contractId,
        recipient: p.recipient,
        amount: p.amountStroops,
        assetCode: treasury.assetCode,
        memo: p.description,
        status: "CONFIRMED",
        metadata: JSON.stringify({
          kind: "PAYMENT",
          paymentId: payment.id,
          source: payment.source,
          description: p.description,
          localStatus: payment.status,
        }),
      },
    });
    await tx.payment.update({
      where: { id: payment.id },
      data: { txHash: action.hash, failureReason: payment.failureReason },
    });
    return { receiptId: receipt.id, paymentId: payment.id };
  }

  await tx.payment.update({
    where: { id: payment.id },
    data: {
      status: "CONFIRMED",
      txHash: action.hash,
      executedAt: now,
      failureReason: null,
      approvedAt: payment.approvedAt ?? now,
    },
  });
  const activity = await tx.activity.create({
    data: {
      treasuryId: treasury.id,
      type: "PAYMENT",
      amount: p.amountStroops,
      assetCode: treasury.assetCode,
      counterparty: p.recipient,
      txHash: action.hash,
      status: "CONFIRMED",
      metadata: JSON.stringify({
        paymentId: payment.id,
        description: p.description,
        source: payment.source,
        agentId: payment.agentId,
      }),
    },
  });
  const receipt = await tx.receipt.create({
    data: {
      treasuryId: treasury.id,
      paymentId: payment.id,
      activityId: activity.id,
      txHash: action.hash,
      ledger: ctx.ledger,
      sender: treasury.contractId,
      recipient: p.recipient,
      amount: p.amountStroops,
      assetCode: treasury.assetCode,
      memo: p.description,
      status: "CONFIRMED",
      metadata: JSON.stringify({
        kind: "PAYMENT",
        paymentId: payment.id,
        source: payment.source,
        description: p.description,
      }),
    },
  });
  return { receiptId: receipt.id, paymentId: payment.id };
}

async function applyUpdatePolicy(ctx: EffectContext): Promise<Record<string, unknown>> {
  const p = ctx.payload as unknown as UpdatePolicyPayload;
  const { tx, action, treasury } = ctx;
  const version = await nextPolicyVersion(tx, treasury.id);
  await tx.policyVersion.create({
    data: {
      treasuryId: treasury.id,
      version,
      perTxLimit: p.perTxLimitStroops,
      dailyLimit: p.dailyLimitStroops,
      approvalThreshold: p.approvalThresholdStroops,
      startHour: p.startHour,
      endHour: p.endHour,
      allowedRecipients: JSON.stringify(p.allowedRecipients),
      active: p.active,
      paused: p.paused,
      txHash: action.hash,
      createdBy: action.ownerAddress,
    },
  });
  await recordOwnerActivity(ctx, "POLICY_UPDATED", {
    version,
    perTxLimit: p.perTxLimitStroops,
    dailyLimit: p.dailyLimitStroops,
    approvalThreshold: p.approvalThresholdStroops,
    active: p.active,
  });
  return { version };
}

async function applySetPaused(ctx: EffectContext): Promise<Record<string, unknown>> {
  const p = ctx.payload as unknown as SetPausedPayload;
  const { tx, action, treasury } = ctx;
  const latest = await tx.policyVersion.findFirst({
    where: { treasuryId: treasury.id },
    orderBy: { version: "desc" },
  });
  if (!latest) {
    throw new AppError(500, "POLICY_MISSING", "No policy snapshot exists for this treasury.");
  }
  const version = await nextPolicyVersion(tx, treasury.id);
  await tx.policyVersion.create({
    data: {
      treasuryId: treasury.id,
      version,
      perTxLimit: latest.perTxLimit,
      dailyLimit: latest.dailyLimit,
      approvalThreshold: latest.approvalThreshold,
      startHour: latest.startHour,
      endHour: latest.endHour,
      allowedRecipients: latest.allowedRecipients,
      active: latest.active,
      paused: p.paused,
      txHash: action.hash,
      createdBy: action.ownerAddress,
    },
  });
  await recordOwnerActivity(ctx, p.paused ? "TREASURY_PAUSED" : "TREASURY_UNPAUSED", {
    paused: p.paused,
    version,
  });
  return { version, paused: p.paused };
}

async function applySetAgent(ctx: EffectContext): Promise<Record<string, unknown>> {
  const p = ctx.payload as unknown as SetAgentPayload;
  const { tx, action, treasury, now } = ctx;
  const agent = await tx.agent.findUnique({ where: { id: p.agentId } });
  if (!agent) {
    throw new AppError(500, "AGENT_MISSING", "The agent for this action no longer exists.");
  }
  const status = p.active ? "ACTIVE" : agent.status === "REVOKED" ? "REVOKED" : "PAUSED";
  await tx.agent.update({
    where: { id: agent.id },
    data: {
      name: p.name,
      perTxLimit: p.perTxLimitStroops,
      dailyLimit: p.dailyLimitStroops,
      canExecute: p.canExecute,
      status,
      activatedAt: p.active ? (agent.activatedAt ?? now) : agent.activatedAt,
      txHash: action.hash,
    },
  });
  await tx.activity.create({
    data: {
      treasuryId: treasury.id,
      type: "AGENT_UPDATED",
      amount: "0",
      assetCode: treasury.assetCode,
      counterparty: p.stellarAddress,
      txHash: action.hash,
      status: "CONFIRMED",
      metadata: JSON.stringify({
        agentId: agent.id,
        name: p.name,
        active: p.active,
        canExecute: p.canExecute,
        perTxLimit: p.perTxLimitStroops,
        dailyLimit: p.dailyLimitStroops,
        mode: p.mode,
      }),
    },
  });
  return { agentId: agent.id, status };
}

async function applyRemoveAgent(ctx: EffectContext): Promise<Record<string, unknown>> {
  const p = ctx.payload as unknown as RemoveAgentPayload;
  const { tx, action, treasury, now } = ctx;
  const agent = await tx.agent.findUnique({ where: { id: p.agentId } });
  if (!agent) {
    throw new AppError(500, "AGENT_MISSING", "The agent for this action no longer exists.");
  }
  await tx.agent.update({
    where: { id: agent.id },
    data: { status: "REVOKED", revokedAt: now, txHash: action.hash },
  });
  await tx.activity.create({
    data: {
      treasuryId: treasury.id,
      type: "AGENT_REVOKED",
      amount: "0",
      assetCode: treasury.assetCode,
      counterparty: p.stellarAddress,
      txHash: action.hash,
      status: "CONFIRMED",
      metadata: JSON.stringify({ agentId: agent.id, name: agent.name }),
    },
  });
  return { agentId: agent.id, status: "REVOKED" };
}

async function applySetAllocationRules(ctx: EffectContext): Promise<Record<string, unknown>> {
  const p = ctx.payload as unknown as SetAllocationRulesPayload;
  const { tx, action, treasury } = ctx;
  const version = await nextRuleSetVersion(tx, treasury.id);
  await tx.allocationRuleSet.updateMany({
    where: { treasuryId: treasury.id, active: true },
    data: { active: false },
  });
  await tx.allocationRuleSet.create({
    data: {
      treasuryId: treasury.id,
      version,
      rules: JSON.stringify(p.rules),
      active: true,
      txHash: action.hash,
      createdBy: action.ownerAddress,
    },
  });
  await recordOwnerActivity(ctx, "ALLOCATION_RULES_UPDATED", {
    version,
    count: p.rules.length,
  });
  return { version };
}

async function applyClearAllocationRules(ctx: EffectContext): Promise<Record<string, unknown>> {
  const { tx, treasury } = ctx;
  await tx.allocationRuleSet.updateMany({
    where: { treasuryId: treasury.id, active: true },
    data: { active: false },
  });
  await recordOwnerActivity(ctx, "ALLOCATION_RULES_CLEARED", {});
  return {};
}

async function applyExecuteAllocation(ctx: EffectContext): Promise<Record<string, unknown>> {
  const p = ctx.payload as unknown as ExecuteAllocationPayload;
  const { tx, action, treasury, now } = ctx;
  const run = await tx.allocationRun.findUnique({ where: { id: p.runId } });
  if (!run) {
    throw new AppError(
      500,
      "ALLOCATION_RUN_MISSING",
      "The allocation run for this action no longer exists.",
    );
  }
  const existingReceipt = await tx.receipt.findUnique({ where: { txHash: action.hash } });
  if (run.status === "CONFIRMED" && existingReceipt) {
    return { receiptId: existingReceipt.id, runId: run.id };
  }
  await tx.allocationRun.update({
    where: { id: run.id },
    data: {
      status: "CONFIRMED",
      txHash: action.hash,
      confirmedAt: now,
      failureReason: null,
    },
  });
  const recipientLabel =
    p.distributions.length === 1
      ? p.distributions[0].destination
      : `${p.distributions.length} allocation recipients`;
  const activity = await tx.activity.create({
    data: {
      treasuryId: treasury.id,
      type: "ALLOCATION_EXECUTED",
      amount: p.totalAmountStroops,
      assetCode: treasury.assetCode,
      counterparty: "Revenue allocation",
      txHash: action.hash,
      status: "CONFIRMED",
      metadata: JSON.stringify({ runId: run.id, distributions: p.distributions }),
    },
  });
  const receipt = await tx.receipt.create({
    data: {
      treasuryId: treasury.id,
      activityId: activity.id,
      txHash: action.hash,
      ledger: ctx.ledger,
      sender: treasury.contractId,
      recipient: recipientLabel,
      amount: p.totalAmountStroops,
      assetCode: treasury.assetCode,
      memo: "Revenue allocation",
      status: "CONFIRMED",
      metadata: JSON.stringify({
        kind: "ALLOCATION",
        runId: run.id,
        distributions: p.distributions,
      }),
    },
  });
  return { receiptId: receipt.id, runId: run.id };
}

async function applyRenewTtl(ctx: EffectContext): Promise<Record<string, unknown>> {
  // Renewing TTL moves no funds and changes no policy, so there is no
  // payment, receipt or policy snapshot to record. The activity entry keeps
  // an auditable trail of who paid the network fee to keep the state live.
  const p = ctx.payload as unknown as RenewTtlPayload;
  const keeperSupported = p.keeperSupported !== false;
  const activity = await ctx.tx.activity.create({
    data: {
      treasuryId: ctx.treasury.id,
      type: "STATE_RENEWED",
      amount: "0",
      assetCode: ctx.treasury.assetCode,
      counterparty: ctx.action.ownerAddress,
      txHash: ctx.action.hash,
      status: "CONFIRMED",
      metadata: JSON.stringify({
        method: p.method,
        restored: p.restored,
        referenceCount: p.referenceCount,
        keeperSupported,
      }),
    },
  });
  return { activityId: activity.id, restored: p.restored, keeperSupported };
}

const EFFECT_HANDLERS: Record<string, EffectHandler> = {
  DEPOSIT: applyDeposit,
  WITHDRAW: applyWithdraw,
  PAY: applyPay,
  UPDATE_POLICY: applyUpdatePolicy,
  SET_PAUSED: applySetPaused,
  SET_AGENT: applySetAgent,
  REMOVE_AGENT: applyRemoveAgent,
  SET_ALLOCATION_RULES: applySetAllocationRules,
  CLEAR_ALLOCATION_RULES: applyClearAllocationRules,
  EXECUTE_ALLOCATION: applyExecuteAllocation,
  RENEW_TTL: applyRenewTtl,
};

async function applyCreateTreasury(
  ctx: Omit<EffectContext, "treasury">,
  createContractId: string | null,
): Promise<Record<string, unknown>> {
  const p = ctx.payload as unknown as CreateTreasuryPayload;
  const asset = getConfig().stellar.assets.find((item) => item.code === p.assetCode);
  if (!asset) {
    throw new AppError(500, "ASSET_UNKNOWN", "The treasury asset is no longer configured.");
  }
  if (!createContractId) {
    throw new AppError(500, "TREASURY_NOT_INDEXED", "Missing treasury address.");
  }

  const { tx, action } = ctx;
  await tx.user.upsert({
    where: { address: action.ownerAddress },
    create: { address: action.ownerAddress },
    update: {},
  });
  const existing = await tx.treasury.findUnique({
    where: { ownerAddress: action.ownerAddress },
  });
  if (existing) {
    return { treasuryId: existing.id, contractId: existing.contractId };
  }
  const treasury = await tx.treasury.create({
    data: {
      ownerAddress: action.ownerAddress,
      contractId: createContractId,
      assetCode: asset.code,
      assetIssuer: asset.issuer,
      assetContractId: asset.contractId,
      network: getConfig().stellar.network,
    },
  });
  await tx.policyVersion.create({
    data: {
      treasuryId: treasury.id,
      version: 1,
      perTxLimit: p.perTxLimitStroops,
      dailyLimit: p.dailyLimitStroops,
      approvalThreshold: p.approvalThresholdStroops,
      startHour: p.startHour,
      endHour: p.endHour,
      allowedRecipients: JSON.stringify(p.allowedRecipients),
      active: p.active,
      paused: false,
      txHash: action.hash,
      createdBy: action.ownerAddress,
    },
  });
  await tx.activity.create({
    data: {
      treasuryId: treasury.id,
      type: "TREASURY_CREATED",
      amount: "0",
      assetCode: asset.code,
      counterparty: action.ownerAddress,
      txHash: action.hash,
      status: "CONFIRMED",
      metadata: JSON.stringify({
        contractId: createContractId,
        assetCode: asset.code,
        assetContractId: asset.contractId,
      }),
    },
  });
  return { treasuryId: treasury.id, contractId: createContractId };
}

/**
 * Dispatches a confirmed action to its effect handler. `CREATE_TREASURY` is
 * handled separately because it creates the treasury every other action needs.
 */
export async function applyConfirmedEffects(
  tx: Prisma.TransactionClient,
  action: PreparedAction,
  kind: string,
  payload: Record<string, unknown>,
  ledger: number,
  createContractId: string | null,
): Promise<Record<string, unknown>> {
  const base = { tx, action, payload, ledger, now: new Date() };

  if (kind === "CREATE_TREASURY") {
    return applyCreateTreasury(base, createContractId);
  }

  const handler = EFFECT_HANDLERS[kind];
  if (!handler) {
    throw new AppError(500, "UNKNOWN_ACTION", `Unsupported action kind: ${kind}`);
  }

  const treasury = await tx.treasury.findUnique({ where: { id: action.treasuryId as string } });
  if (!treasury) {
    throw new AppError(500, "TREASURY_MISSING", "The treasury for this action no longer exists.");
  }
  return handler({ ...base, treasury });
}
