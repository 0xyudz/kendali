import type { PreparedAction } from "@prisma/client";
import type { ActionKindDTO, AllocationRuleDTO, AllocationShareDTO } from "@/lib/dto";
import type { ContractKind } from "../stellar/errors";

/**
 * The payload shapes persisted on `PreparedAction.payload`. They form the
 * contract between the moment a transaction is prepared (one service per
 * feature) and the moment it is confirmed on-chain and applied to the database.
 */

export type ActionKind = ActionKindDTO;

export interface CreateTreasuryPayload {
  assetCode: string;
  perTxLimitStroops: string;
  dailyLimitStroops: string;
  approvalThresholdStroops: string;
  startHour: number;
  endHour: number;
  allowedRecipients: string[];
  active: boolean;
  salt: string;
}

export interface DepositPayload {
  amountStroops: string;
}

export interface WithdrawPayload {
  to: string;
  amountStroops: string;
}

export interface PayPayload {
  paymentId: string;
  recipient: string;
  amountStroops: string;
  description: string;
  paymentRef: string;
  executor: string;
}

export interface UpdatePolicyPayload {
  perTxLimitStroops: string;
  dailyLimitStroops: string;
  approvalThresholdStroops: string;
  startHour: number;
  endHour: number;
  allowedRecipients: string[];
  active: boolean;
  paused: boolean;
}

export interface SetPausedPayload {
  paused: boolean;
}

export interface SetAgentPayload {
  agentId: string;
  name: string;
  stellarAddress: string;
  perTxLimitStroops: string;
  dailyLimitStroops: string;
  canExecute: boolean;
  active: boolean;
  mode: "ACTIVATE" | "PAUSE" | "UPDATE";
}

export interface RemoveAgentPayload {
  agentId: string;
  stellarAddress: string;
}

export interface SetAllocationRulesPayload {
  rules: AllocationRuleDTO[];
}

export type ClearAllocationRulesPayload = Record<string, never>;

export interface ExecuteAllocationPayload {
  runId: string;
  totalAmountStroops: string;
  allocationRef: string;
  rules: AllocationRuleDTO[];
  distributions: AllocationShareDTO[];
}

export interface RenewTtlPayload {
  method: string;
  restored: boolean;
  referenceCount: number;
  /** False when the deployed Wasm predates the keeper entrypoints. */
  keeperSupported?: boolean;
}

export function contractKindForAction(kind: ActionKind): ContractKind {
  return kind === "CREATE_TREASURY" ? "factory" : "treasury";
}

export function parsePayload<T>(action: Pick<PreparedAction, "payload">): T {
  return JSON.parse(action.payload) as T;
}
