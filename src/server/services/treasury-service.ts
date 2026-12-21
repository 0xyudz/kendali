import { randomBytes } from "node:crypto";
import type { Activity, Treasury } from "@prisma/client";
import {
  isValidAccountAddress,
  isValidStellarAddress,
} from "@/domain/address";
import { DomainError } from "@/domain/errors";
import { parsePositiveStroops, parseStroops } from "@/domain/money";
import { validatePolicyInput } from "@/domain/policy";
import type { ActivityDTO, ChainStateDTO, TreasuryDTO, TreasuryPageData } from "@/lib/dto";
import { explorerContractUrl, explorerTxUrl, getAssetConfig, getConfig } from "../config";
import { prisma } from "../db";
import { AppError, conflict, notFound } from "../http";
import { readTreasuryChainState } from "../stellar/reads";
import {
  scAddress,
  scAddressVec,
  scBool,
  scBytesHex,
  scI128,
  scU32,
} from "../stellar/encoding";
import { prepareAction, type CreateTreasuryPayload } from "./action-service";

export function toTreasuryDTO(row: Treasury): TreasuryDTO {
  return {
    id: row.id,
    contractId: row.contractId,
    ownerAddress: row.ownerAddress,
    assetCode: row.assetCode,
    assetIssuer: row.assetIssuer,
    assetContractId: row.assetContractId,
    network: row.network,
    createdAt: row.createdAt.toISOString(),
    explorerUrl: explorerContractUrl(row.contractId),
  };
}

export async function getTreasuryByOwner(ownerAddress: string): Promise<Treasury | null> {
  return prisma.treasury.findUnique({ where: { ownerAddress } });
}

export async function requireTreasury(ownerAddress: string): Promise<Treasury> {
  const treasury = await getTreasuryByOwner(ownerAddress);
  if (!treasury) {
    throw notFound(
      "TREASURY_NOT_FOUND",
      "No treasury exists for this account yet. Create your treasury first.",
    );
  }
  return treasury;
}

export function toActivityDTO(
  row: Activity & { receipt?: { id: string } | null },
): ActivityDTO {
  let metadata: Record<string, unknown> | null = null;
  if (row.metadata) {
    try {
      metadata = JSON.parse(row.metadata) as Record<string, unknown>;
    } catch {
      metadata = null;
    }
  }
  return {
    id: row.id,
    type: row.type,
    amountStroops: row.amount,
    assetCode: row.assetCode,
    counterparty: row.counterparty,
    txHash: row.txHash,
    status: row.status,
    occurredAt: row.occurredAt.toISOString(),
    explorerUrl: explorerTxUrl(row.txHash),
    receiptId: row.receipt?.id ?? null,
    metadata,
  };
}

export async function listRecentActivities(
  treasuryId: string,
  limit = 12,
): Promise<ActivityDTO[]> {
  const rows = await prisma.activity.findMany({
    where: { treasuryId },
    orderBy: { occurredAt: "desc" },
    take: limit,
    include: { receipt: { select: { id: true } } },
  });
  return rows.map(toActivityDTO);
}

export async function readChainStateSafe(
  treasury: Treasury,
): Promise<{ chain: ChainStateDTO | null; chainError: string | null }> {
  try {
    const chain = await readTreasuryChainState({
      contractId: treasury.contractId,
      ownerAddress: treasury.ownerAddress,
    });
    return { chain, chainError: null };
  } catch (error) {
    if (error instanceof AppError) {
      return { chain: null, chainError: error.message };
    }
    console.error("[kendali] failed to read treasury chain state:", error);
    return {
      chain: null,
      chainError: "Could not read on-chain treasury state from the Stellar network.",
    };
  }
}

export async function getTreasuryPageData(ownerAddress: string): Promise<TreasuryPageData> {
  const treasury = await getTreasuryByOwner(ownerAddress);
  if (!treasury) {
    return {
      treasury: null,
      chain: null,
      chainError: null,
      recentActivity: [],
      agentsCount: 0,
      activeAgentsCount: 0,
    };
  }

  const [{ chain, chainError }, recentActivity, agentsCount, activeAgentsCount] =
    await Promise.all([
      readChainStateSafe(treasury),
      listRecentActivities(treasury.id, 12),
      prisma.agent.count({ where: { treasuryId: treasury.id } }),
      prisma.agent.count({ where: { treasuryId: treasury.id, status: "ACTIVE" } }),
    ]);

  return {
    treasury: toTreasuryDTO(treasury),
    chain,
    chainError,
    recentActivity,
    agentsCount,
    activeAgentsCount,
  };
}

export interface CreateTreasuryInput {
  assetCode: string;
  perTxLimit: string;
  dailyLimit: string;
  approvalThreshold: string;
  startHour: number;
  endHour: number;
  allowedRecipients: string[];
  active: boolean;
}

function parsePolicyAmounts(input: {
  perTxLimit: string;
  dailyLimit: string;
  approvalThreshold: string;
}): { perTxLimit: bigint; dailyLimit: bigint; approvalThreshold: bigint } {
  try {
    return {
      perTxLimit: parsePositiveStroops(input.perTxLimit),
      dailyLimit: parsePositiveStroops(input.dailyLimit),
      approvalThreshold: parseStroops(input.approvalThreshold),
    };
  } catch (error) {
    if (error instanceof DomainError) throw error;
    throw error;
  }
}

export async function prepareCreateTreasury(
  ownerAddress: string,
  input: CreateTreasuryInput,
) {
  const asset = getAssetConfig(input.assetCode);
  if (!asset) {
    throw new AppError(400, "UNSUPPORTED_ASSET", `Asset "${input.assetCode}" is not configured.`);
  }

  const amounts = parsePolicyAmounts(input);
  const policy = validatePolicyInput(
    {
      perTxLimit: amounts.perTxLimit,
      dailyLimit: amounts.dailyLimit,
      approvalThreshold: amounts.approvalThreshold,
      startHour: input.startHour,
      endHour: input.endHour,
      allowedRecipients: input.allowedRecipients,
    },
    isValidAccountAddress,
  );

  const existing = await prisma.treasury.findUnique({ where: { ownerAddress } });
  if (existing) {
    throw conflict("TREASURY_EXISTS", "A treasury already exists for this account.");
  }
  const pendingDeployment = await prisma.preparedAction.findFirst({
    where: {
      ownerAddress,
      kind: "CREATE_TREASURY",
      status: { in: ["PREPARED", "SUBMITTING", "SUBMITTED"] },
      expiresAt: { gt: new Date() },
    },
  });
  if (pendingDeployment) {
    throw conflict(
      "TREASURY_DEPLOYMENT_PENDING",
      "A treasury deployment is already waiting for signature. Complete or let it expire before starting another.",
    );
  }

  const salt = randomBytes(32).toString("hex");
  const payload: CreateTreasuryPayload = {
    assetCode: asset.code,
    perTxLimitStroops: policy.perTxLimit.toString(),
    dailyLimitStroops: policy.dailyLimit.toString(),
    approvalThresholdStroops: policy.approvalThreshold.toString(),
    startHour: policy.startHour,
    endHour: policy.endHour,
    allowedRecipients: policy.allowedRecipients,
    active: input.active,
    salt,
  };

  return prepareAction({
    kind: "CREATE_TREASURY",
    ownerAddress,
    treasuryId: null,
    agentId: null,
    signerAddress: ownerAddress,
    contractId: getConfig().stellar.factoryContractId,
    method: "create_treasury",
    args: [
      scAddress(ownerAddress),
      scAddress(asset.contractId),
      scI128(policy.perTxLimit),
      scI128(policy.dailyLimit),
      scI128(policy.approvalThreshold),
      scU32(policy.startHour),
      scU32(policy.endHour),
      scAddressVec(policy.allowedRecipients),
      scBool(input.active),
      scBytesHex(salt),
    ],
    payload: payload as unknown as Record<string, unknown>,
    summary: `Deploy a ${asset.code} treasury with your initial spending policy`,
  });
}

export async function prepareDeposit(ownerAddress: string, amountInput: string) {
  const treasury = await requireTreasury(ownerAddress);
  const amount = parsePositiveStroops(amountInput);

  return prepareAction({
    kind: "DEPOSIT",
    ownerAddress,
    treasuryId: treasury.id,
    agentId: null,
    signerAddress: ownerAddress,
    contractId: treasury.contractId,
    method: "deposit",
    args: [scAddress(ownerAddress), scI128(amount)],
    payload: { amountStroops: amount.toString() },
    summary: `Deposit ${amountInput} ${treasury.assetCode} into the treasury`,
  });
}

export async function prepareWithdraw(ownerAddress: string, toInput: string, amountInput: string) {
  const treasury = await requireTreasury(ownerAddress);
  const to = toInput.trim();
  if (!isValidStellarAddress(to)) {
    throw new DomainError("INVALID_ADDRESS", "Enter a valid Stellar account or contract address.");
  }
  if (to === treasury.contractId) {
    throw new DomainError("INVALID_ADDRESS", "The withdrawal destination cannot be the treasury itself.");
  }
  const amount = parsePositiveStroops(amountInput);

  return prepareAction({
    kind: "WITHDRAW",
    ownerAddress,
    treasuryId: treasury.id,
    agentId: null,
    signerAddress: ownerAddress,
    contractId: treasury.contractId,
    method: "withdraw",
    args: [scAddress(to), scI128(amount)],
    payload: { to, amountStroops: amount.toString() },
    summary: `Withdraw ${amountInput} ${treasury.assetCode} to ${to.slice(0, 6)}…${to.slice(-4)}`,
  });
}

export async function prepareSetPaused(ownerAddress: string, paused: boolean) {
  const treasury = await requireTreasury(ownerAddress);

  return prepareAction({
    kind: "SET_PAUSED",
    ownerAddress,
    treasuryId: treasury.id,
    agentId: null,
    signerAddress: ownerAddress,
    contractId: treasury.contractId,
    method: "set_paused",
    args: [scBool(paused)],
    payload: { paused },
    summary: paused ? "Pause all policy-checked payments" : "Resume policy-checked payments",
  });
}
