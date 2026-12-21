import type { Account } from "@stellar/stellar-sdk";
import type { AllocationRuleDTO, ChainStateDTO, PolicyDTO } from "@/lib/dto";
import { AppError } from "../http";
import { getRpcAccount, simulateViewWithAccount } from "./client";
import {
  asBigInt,
  asBoolean,
  asNumber,
  asRecord,
  asString,
  decodeScVal,
  scAddress,
  scBytesHex,
} from "./encoding";

export interface OnchainPolicy {
  perTxLimit: bigint;
  dailyLimit: bigint;
  approvalThreshold: bigint;
  startHour: number;
  endHour: number;
  allowedRecipients: string[];
  active: boolean;
}

export interface OnchainAgent {
  perTxLimit: bigint;
  dailyLimit: bigint;
  canExecute: boolean;
  active: boolean;
}

export function decodePolicy(value: unknown): OnchainPolicy {
  const record = asRecord(value, "policy");
  const recipientsRaw = record.allowed_recipients;
  if (!Array.isArray(recipientsRaw)) {
    throw new Error("Unexpected allowed_recipients value returned by the contract.");
  }
  return {
    perTxLimit: asBigInt(record.per_tx_limit, "per-transaction limit"),
    dailyLimit: asBigInt(record.daily_limit, "daily limit"),
    approvalThreshold: asBigInt(record.approval_threshold, "approval threshold"),
    startHour: asNumber(record.start_hour, "start hour"),
    endHour: asNumber(record.end_hour, "end hour"),
    allowedRecipients: recipientsRaw.map((item) => asString(item, "allowed recipient")),
    active: asBoolean(record.active, "policy active flag"),
  };
}

export function decodeAgent(value: unknown): OnchainAgent | null {
  if (value === null || value === undefined) return null;
  const record = asRecord(value, "agent permission");
  return {
    perTxLimit: asBigInt(record.per_tx_limit, "agent per-transaction limit"),
    dailyLimit: asBigInt(record.daily_limit, "agent daily limit"),
    canExecute: asBoolean(record.can_execute, "agent execution flag"),
    active: asBoolean(record.active, "agent active flag"),
  };
}

export function decodeAllocationRules(value: unknown): AllocationRuleDTO[] {
  if (!Array.isArray(value)) {
    throw new Error("Unexpected allocation rules value returned by the contract.");
  }
  return value.map((item) => {
    const record = asRecord(item, "allocation rule");
    return {
      label: asString(record.label, "allocation label"),
      destination: asString(record.destination, "allocation destination"),
      bps: asNumber(record.bps, "allocation bps"),
    };
  });
}

export function toPolicyDTO(
  policy: OnchainPolicy,
  paused: boolean,
  dailySpent: bigint,
): PolicyDTO {
  return {
    perTxLimitStroops: policy.perTxLimit.toString(),
    dailyLimitStroops: policy.dailyLimit.toString(),
    approvalThresholdStroops: policy.approvalThreshold.toString(),
    startHour: policy.startHour,
    endHour: policy.endHour,
    allowedRecipients: policy.allowedRecipients,
    active: policy.active,
    paused,
    dailySpentStroops: dailySpent.toString(),
  };
}

async function view<T>(
  account: Account,
  contractId: string,
  method: string,
  args: Parameters<typeof simulateViewWithAccount>[3],
  decode: (value: unknown) => T,
): Promise<T> {
  const { retval } = await simulateViewWithAccount(account, contractId, method, args);
  return decode(decodeScVal(retval));
}

export async function getPolicyOnchain(
  account: Account,
  contractId: string,
): Promise<OnchainPolicy> {
  return view(account, contractId, "get_policy", [], decodePolicy);
}

export async function getPausedOnchain(account: Account, contractId: string): Promise<boolean> {
  return view(account, contractId, "get_paused", [], (value) =>
    asBoolean(value, "paused flag"),
  );
}

export async function getSpentTodayOnchain(account: Account, contractId: string): Promise<bigint> {
  return view(account, contractId, "get_spent_today", [], (value) =>
    asBigInt(value, "daily spend"),
  );
}

export async function getBalanceOnchain(account: Account, contractId: string): Promise<bigint> {
  return view(account, contractId, "get_balance", [], (value) => asBigInt(value, "balance"));
}

export async function getAllocationRulesOnchain(
  account: Account,
  contractId: string,
): Promise<AllocationRuleDTO[]> {
  return view(account, contractId, "get_allocation_rules", [], decodeAllocationRules);
}

export async function getAgentOnchain(
  account: Account,
  contractId: string,
  agentAddress: string,
): Promise<OnchainAgent | null> {
  return view(account, contractId, "get_agent", [scAddress(agentAddress)], decodeAgent);
}

export async function getAgentSpentTodayOnchain(
  account: Account,
  contractId: string,
  agentAddress: string,
): Promise<bigint> {
  return view(account, contractId, "get_agent_spent_today", [scAddress(agentAddress)], (value) =>
    asBigInt(value, "agent daily spend"),
  );
}

export async function getTreasuryFromFactory(
  account: Account,
  factoryContractId: string,
  saltHex: string,
): Promise<string | null> {
  const { retval } = await simulateViewWithAccount(account, factoryContractId, "get_treasury", [
    scBytesHex(saltHex),
  ], "factory");
  const native = decodeScVal(retval);
  if (native === null || native === undefined) return null;
  return asString(native, "treasury address");
}

/**
 * Looks up the treasury deployed for an owner through the factory.
 *
 * Factories deployed before the one-treasury-per-owner rule do not expose
 * `get_treasury_for_owner`; calling it there fails with `MissingValue`. That is
 * an expected version skew, not an outage, so it resolves to `null` and callers
 * fall back to the salt lookup.
 */
export async function getTreasuryForOwner(
  account: Account,
  factoryContractId: string,
  ownerAddress: string,
): Promise<string | null> {
  try {
    const { retval } = await simulateViewWithAccount(
      account,
      factoryContractId,
      "get_treasury_for_owner",
      [scAddress(ownerAddress)],
      "factory",
    );
    const native = decodeScVal(retval);
    if (native === null || native === undefined) return null;
    return asString(native, "treasury address");
  } catch (error) {
    if (error instanceof AppError) {
      const details = error.details as { raw?: string } | undefined;
      const raw = details?.raw ?? error.message;
      if (/MissingValue|MissingValue|missing value/i.test(raw)) {
        return null;
      }
    }
    throw error;
  }
}

export interface TreasuryRef {
  contractId: string;
  ownerAddress: string;
}

/**
 * Loads the complete on-chain state for a treasury. The owner account is
 * fetched once and reused across the parallel simulations.
 */
export async function readTreasuryChainState(treasury: TreasuryRef): Promise<ChainStateDTO> {
  const account = await getRpcAccount(treasury.ownerAddress);
  const [policy, paused, spent, balance, rules] = await Promise.all([
    getPolicyOnchain(account, treasury.contractId),
    getPausedOnchain(account, treasury.contractId),
    getSpentTodayOnchain(account, treasury.contractId),
    getBalanceOnchain(account, treasury.contractId),
    getAllocationRulesOnchain(account, treasury.contractId),
  ]);
  return {
    balanceStroops: balance.toString(),
    policy: toPolicyDTO(policy, paused, spent),
    allocationRules: rules,
    fetchedAt: new Date().toISOString(),
  };
}

export interface PolicyReadResult {
  policy: OnchainPolicy;
  paused: boolean;
  dailySpent: bigint;
}

export async function readPolicyState(treasury: TreasuryRef): Promise<PolicyReadResult> {
  const account = await getRpcAccount(treasury.ownerAddress);
  const [policy, paused, dailySpent] = await Promise.all([
    getPolicyOnchain(account, treasury.contractId),
    getPausedOnchain(account, treasury.contractId),
    getSpentTodayOnchain(account, treasury.contractId),
  ]);
  return { policy, paused, dailySpent };
}

export async function readBalance(treasury: TreasuryRef): Promise<bigint> {
  const account = await getRpcAccount(treasury.ownerAddress);
  return getBalanceOnchain(account, treasury.contractId);
}

export async function readAllocationRules(treasury: TreasuryRef): Promise<AllocationRuleDTO[]> {
  const account = await getRpcAccount(treasury.ownerAddress);
  return getAllocationRulesOnchain(account, treasury.contractId);
}

export async function readAgentState(
  treasury: TreasuryRef,
  agentAddress: string,
): Promise<{ permission: OnchainAgent | null; spentToday: bigint }> {
  const account = await getRpcAccount(treasury.ownerAddress);
  const [permission, spentToday] = await Promise.all([
    getAgentOnchain(account, treasury.contractId, agentAddress),
    getAgentSpentTodayOnchain(account, treasury.contractId, agentAddress),
  ]);
  return { permission, spentToday };
}
