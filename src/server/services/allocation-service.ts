import { randomBytes } from "node:crypto";
import type { AllocationRuleSet, AllocationRun, Treasury } from "@prisma/client";
import { isValidStellarAddress } from "@/domain/address";
import {
  computeAllocation,
  validateAllocationRules,
  type AllocationRule,
} from "@/domain/allocation";
import { DomainError } from "@/domain/errors";
import { formatStroops, parsePercentToBps, parsePositiveStroops } from "@/domain/money";
import type {
  AllocationPageData,
  AllocationRuleDTO,
  AllocationRuleSetDTO,
  AllocationRunDTO,
  AllocationShareDTO,
  PreparedActionDTO,
} from "@/lib/dto";
import { explorerTxUrl } from "../config";
import { prisma } from "../db";
import { AppError, conflict, notFound, unprocessable } from "../http";
import { getRpcAccount } from "../stellar/client";
import { scAllocationRules, scBytesHex, scI128 } from "../stellar/encoding";
import {
  getBalanceOnchain,
  getAllocationRulesOnchain,
} from "../stellar/reads";
import {
  prepareAction,
  type ExecuteAllocationPayload,
  type SetAllocationRulesPayload,
} from "./action-service";
import { readChainStateSafe, requireTreasury } from "./treasury-service";

function parseRulesJson(raw: string): AllocationRuleDTO[] {
  try {
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed
      .filter(
        (item): item is AllocationRuleDTO =>
          item &&
          typeof item.label === "string" &&
          typeof item.destination === "string" &&
          typeof item.bps === "number",
      )
      .map((item) => ({ label: item.label, destination: item.destination, bps: item.bps }));
  } catch {
    return [];
  }
}

function parseDistributionsJson(raw: string): AllocationShareDTO[] {
  try {
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? (parsed as AllocationShareDTO[]) : [];
  } catch {
    return [];
  }
}

export function toRuleSetDTO(row: AllocationRuleSet): AllocationRuleSetDTO {
  return {
    id: row.id,
    version: row.version,
    rules: parseRulesJson(row.rules),
    active: row.active,
    txHash: row.txHash,
    createdAt: row.createdAt.toISOString(),
    explorerUrl: row.txHash ? explorerTxUrl(row.txHash) : null,
  };
}

export function toRunDTO(row: AllocationRun): AllocationRunDTO {
  return {
    id: row.id,
    totalAmountStroops: row.totalAmount,
    assetCode: row.assetCode,
    distributions: parseDistributionsJson(row.distributions),
    status: row.status,
    txHash: row.txHash,
    failureReason: row.failureReason,
    createdAt: row.createdAt.toISOString(),
    confirmedAt: row.confirmedAt?.toISOString() ?? null,
    explorerUrl: row.txHash ? explorerTxUrl(row.txHash) : null,
  };
}

export async function getAllocationPageData(ownerAddress: string): Promise<AllocationPageData> {
  const treasury = await prisma.treasury.findUnique({ where: { ownerAddress } });
  if (!treasury) {
    return {
      chainRules: [],
      chainError: null,
      ruleSets: [],
      runs: [],
      balanceStroops: null,
    };
  }

  const [{ chain, chainError }, ruleSets, runs] = await Promise.all([
    readChainStateSafe(treasury),
    prisma.allocationRuleSet.findMany({
      where: { treasuryId: treasury.id },
      orderBy: { version: "desc" },
      take: 20,
    }),
    prisma.allocationRun.findMany({
      where: { treasuryId: treasury.id },
      orderBy: { createdAt: "desc" },
      take: 50,
    }),
  ]);

  return {
    chainRules: chain?.allocationRules ?? [],
    chainError,
    ruleSets: ruleSets.map(toRuleSetDTO),
    runs: runs.map(toRunDTO),
    balanceStroops: chain?.balanceStroops ?? null,
  };
}

export interface AllocationRuleInput {
  label: string;
  destination: string;
  percent: string;
}

export async function prepareSetAllocationRules(
  ownerAddress: string,
  inputs: AllocationRuleInput[],
): Promise<PreparedActionDTO> {
  const treasury = await requireTreasury(ownerAddress);
  const converted: AllocationRule[] = inputs.map((input) => ({
    label: input.label,
    destination: input.destination,
    bps: parsePercentToBps(input.percent),
  }));
  const rules = validateAllocationRules(converted, isValidStellarAddress);
  const selfDestination = rules.find((rule) => rule.destination === treasury.contractId);
  if (selfDestination) {
    throw new DomainError(
      "ALLOCATION_DESTINATION",
      "An allocation destination cannot be the treasury contract itself.",
    );
  }

  const payload: SetAllocationRulesPayload = { rules };
  return prepareAction({
    kind: "SET_ALLOCATION_RULES",
    ownerAddress,
    treasuryId: treasury.id,
    agentId: null,
    signerAddress: ownerAddress,
    contractId: treasury.contractId,
    method: "set_allocation_rules",
    args: [scAllocationRules(rules)],
    payload: payload as unknown as Record<string, unknown>,
    summary: `Save ${rules.length} allocation rule${rules.length === 1 ? "" : "s"} on-chain`,
  });
}

export async function prepareClearAllocationRules(ownerAddress: string): Promise<PreparedActionDTO> {
  const treasury = await requireTreasury(ownerAddress);
  const account = await getRpcAccount(treasury.ownerAddress);
  const rules = await getAllocationRulesOnchain(account, treasury.contractId);
  if (rules.length === 0) {
    throw conflict("NO_ALLOCATION_RULES", "There are no on-chain allocation rules to clear.");
  }

  return prepareAction({
    kind: "CLEAR_ALLOCATION_RULES",
    ownerAddress,
    treasuryId: treasury.id,
    agentId: null,
    signerAddress: ownerAddress,
    contractId: treasury.contractId,
    method: "clear_allocation_rules",
    args: [],
    payload: {},
    summary: "Clear all on-chain allocation rules",
  });
}

async function readRulesAndBalance(treasury: Treasury): Promise<{
  rules: AllocationRuleDTO[];
  balance: bigint;
}> {
  const account = await getRpcAccount(treasury.ownerAddress);
  const [rules, balance] = await Promise.all([
    getAllocationRulesOnchain(account, treasury.contractId),
    getBalanceOnchain(account, treasury.contractId),
  ]);
  return { rules, balance };
}

function computeDistributions(
  total: bigint,
  rules: AllocationRuleDTO[],
): AllocationShareDTO[] {
  const validated = validateAllocationRules(rules, isValidStellarAddress);
  return computeAllocation(total, validated).map((share) => ({
    label: share.rule.label,
    destination: share.rule.destination,
    bps: share.rule.bps,
    amountStroops: share.amount.toString(),
  }));
}

export interface AllocationPreview {
  totalAmountStroops: string;
  balanceStroops: string;
  sufficientBalance: boolean;
  distributions: AllocationShareDTO[];
}

export async function previewAllocation(
  ownerAddress: string,
  totalAmountInput: string,
): Promise<AllocationPreview> {
  const treasury = await requireTreasury(ownerAddress);
  const total = parsePositiveStroops(totalAmountInput);
  const { rules, balance } = await readRulesAndBalance(treasury);
  if (rules.length === 0) {
    throw unprocessable(
      "NO_ALLOCATION_RULES",
      "Configure allocation rules on-chain before previewing a split.",
    );
  }
  const distributions = computeDistributions(total, rules);
  return {
    totalAmountStroops: total.toString(),
    balanceStroops: balance.toString(),
    sufficientBalance: balance >= total,
    distributions,
  };
}

async function ensureRuleSetSnapshot(
  treasury: Treasury,
  rules: AllocationRuleDTO[],
): Promise<AllocationRuleSet> {
  const active = await prisma.allocationRuleSet.findFirst({
    where: { treasuryId: treasury.id, active: true },
    orderBy: { version: "desc" },
  });
  const serialize = (items: AllocationRuleDTO[]) =>
    JSON.stringify(items.map((item) => ({ label: item.label, destination: item.destination, bps: item.bps })));
  if (active && serialize(parseRulesJson(active.rules)) === serialize(rules)) {
    return active;
  }
  return prisma.$transaction(async (tx) => {
    const aggregate = await tx.allocationRuleSet.aggregate({
      where: { treasuryId: treasury.id },
      _max: { version: true },
    });
    await tx.allocationRuleSet.updateMany({
      where: { treasuryId: treasury.id, active: true },
      data: { active: false },
    });
    return tx.allocationRuleSet.create({
      data: {
        treasuryId: treasury.id,
        version: (aggregate._max.version ?? 0) + 1,
        rules: JSON.stringify(rules),
        active: true,
        txHash: null,
        createdBy: treasury.ownerAddress,
      },
    });
  });
}

export async function prepareAllocationExecution(
  ownerAddress: string,
  totalAmountInput: string,
): Promise<{ action: PreparedActionDTO; run: AllocationRunDTO }> {
  const treasury = await requireTreasury(ownerAddress);
  const total = parsePositiveStroops(totalAmountInput);

  // One allocation execution at a time per treasury. An in-flight action may
  // already be broadcasting, and starting a second run would double-allocate.
  const inFlight = await prisma.preparedAction.findFirst({
    where: {
      treasuryId: treasury.id,
      kind: "EXECUTE_ALLOCATION",
      status: { in: ["PREPARED", "SUBMITTING", "SUBMITTED"] },
      expiresAt: { gt: new Date() },
    },
  });
  if (inFlight) {
    throw conflict(
      "ALLOCATION_IN_PROGRESS",
      "An allocation execution is already waiting for a signature or ledger confirmation. Complete it, or wait for it to expire.",
    );
  }

  const { rules, balance } = await readRulesAndBalance(treasury);
  if (rules.length === 0) {
    throw unprocessable(
      "NO_ALLOCATION_RULES",
      "Configure allocation rules on-chain before executing an allocation.",
    );
  }
  const distributions = computeDistributions(total, rules);
  if (balance < total) {
    throw unprocessable(
      "INSUFFICIENT_BALANCE",
      `The treasury holds ${formatStroops(balance)} ${treasury.assetCode}, which is less than the requested allocation of ${formatStroops(total)} ${treasury.assetCode}.`,
    );
  }

  const ruleSet = await ensureRuleSetSnapshot(treasury, rules);
  const allocationRef = randomBytes(32).toString("hex");

  const run = await prisma.allocationRun.create({
    data: {
      treasuryId: treasury.id,
      ruleSetId: ruleSet.id,
      onchainRef: allocationRef,
      totalAmount: total.toString(),
      assetCode: treasury.assetCode,
      distributions: JSON.stringify(distributions),
      status: "PENDING",
    },
  });

  const payload: ExecuteAllocationPayload = {
    runId: run.id,
    totalAmountStroops: total.toString(),
    allocationRef,
    rules,
    distributions,
  };

  try {
    const action = await prepareAction({
      kind: "EXECUTE_ALLOCATION",
      ownerAddress,
      treasuryId: treasury.id,
      agentId: null,
      activeKey: `allocation:${treasury.id}`,
      signerAddress: ownerAddress,
      contractId: treasury.contractId,
      method: "execute_allocation",
      args: [scI128(total), scBytesHex(allocationRef)],
      payload: payload as unknown as Record<string, unknown>,
      summary: `Allocate ${formatStroops(total)} ${treasury.assetCode} across ${distributions.length} destination${distributions.length === 1 ? "" : "s"}`,
    });
    return { action, run: toRunDTO(run) };
  } catch (error) {
    await prisma.allocationRun.delete({ where: { id: run.id } }).catch(() => undefined);
    throw error;
  }
}

export async function getRunForOwner(ownerAddress: string, runId: string) {
  const treasury = await requireTreasury(ownerAddress);
  const run = await prisma.allocationRun.findFirst({
    where: { id: runId, treasuryId: treasury.id },
  });
  if (!run) {
    throw notFound("ALLOCATION_RUN_NOT_FOUND", "This allocation run was not found.");
  }
  return run;
}

export function allocationError(error: unknown): string {
  if (error instanceof AppError) return error.message;
  if (error instanceof Error) return error.message;
  return "Unexpected error";
}
