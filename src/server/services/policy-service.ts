import type { PolicyVersion } from "@prisma/client";
import { isValidAccountAddress } from "@/domain/address";
import { parsePositiveStroops, parseStroops } from "@/domain/money";
import { validatePolicyInput } from "@/domain/policy";
import type { PoliciesPageData, PolicyDTO, PolicyVersionDTO } from "@/lib/dto";
import { explorerTxUrl } from "../config";
import { prisma } from "../db";
import { AppError } from "../http";
import { readPolicyState, toPolicyDTO } from "../stellar/reads";
import { scAddressVec, scBool, scI128, scU32 } from "../stellar/encoding";
import { prepareAction, type UpdatePolicyPayload } from "./action-service";
import { requireTreasury } from "./treasury-service";

export function parseRecipients(raw: string | null): string[] {
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.filter((item): item is string => typeof item === "string") : [];
  } catch {
    return [];
  }
}

export function toPolicyVersionDTO(row: PolicyVersion): PolicyVersionDTO {
  return {
    id: row.id,
    version: row.version,
    perTxLimitStroops: row.perTxLimit,
    dailyLimitStroops: row.dailyLimit,
    approvalThresholdStroops: row.approvalThreshold,
    startHour: row.startHour,
    endHour: row.endHour,
    allowedRecipients: parseRecipients(row.allowedRecipients),
    active: row.active,
    paused: row.paused,
    txHash: row.txHash,
    createdBy: row.createdBy,
    createdAt: row.createdAt.toISOString(),
    explorerUrl: row.txHash ? explorerTxUrl(row.txHash) : null,
  };
}

export async function getPoliciesPageData(ownerAddress: string): Promise<PoliciesPageData> {
  const treasury = await prisma.treasury.findUnique({ where: { ownerAddress } });
  if (!treasury) {
    return { policy: null, chainError: null, history: [] };
  }

  const historyRows = await prisma.policyVersion.findMany({
    where: { treasuryId: treasury.id },
    orderBy: { version: "desc" },
    take: 50,
  });
  const history = historyRows.map(toPolicyVersionDTO);

  let policy: PolicyDTO | null = null;
  let chainError: string | null = null;
  try {
    const state = await readPolicyState({
      contractId: treasury.contractId,
      ownerAddress: treasury.ownerAddress,
    });
    policy = toPolicyDTO(state.policy, state.paused, state.dailySpent);
  } catch (error) {
    if (error instanceof AppError) {
      chainError = error.message;
    } else {
      console.error("[kendali] failed to read policy state:", error);
      chainError = "Could not read the on-chain policy from the Stellar network.";
    }
  }

  return { policy, chainError, history };
}

export interface UpdatePolicyInput {
  perTxLimit: string;
  dailyLimit: string;
  approvalThreshold: string;
  startHour: number;
  endHour: number;
  allowedRecipients: string[];
  active: boolean;
}

export async function prepareUpdatePolicy(ownerAddress: string, input: UpdatePolicyInput) {
  const treasury = await requireTreasury(ownerAddress);
  const policy = validatePolicyInput(
    {
      perTxLimit: parsePositiveStroops(input.perTxLimit),
      dailyLimit: parsePositiveStroops(input.dailyLimit),
      approvalThreshold: parseStroops(input.approvalThreshold),
      startHour: input.startHour,
      endHour: input.endHour,
      allowedRecipients: input.allowedRecipients,
    },
    isValidAccountAddress,
  );

  const latest = await prisma.policyVersion.findFirst({
    where: { treasuryId: treasury.id },
    orderBy: { version: "desc" },
  });

  const payload: UpdatePolicyPayload = {
    perTxLimitStroops: policy.perTxLimit.toString(),
    dailyLimitStroops: policy.dailyLimit.toString(),
    approvalThresholdStroops: policy.approvalThreshold.toString(),
    startHour: policy.startHour,
    endHour: policy.endHour,
    allowedRecipients: policy.allowedRecipients,
    active: input.active,
    paused: latest?.paused ?? false,
  };

  return prepareAction({
    kind: "UPDATE_POLICY",
    ownerAddress,
    treasuryId: treasury.id,
    agentId: null,
    signerAddress: ownerAddress,
    contractId: treasury.contractId,
    method: "configure_policy",
    args: [
      scI128(policy.perTxLimit),
      scI128(policy.dailyLimit),
      scI128(policy.approvalThreshold),
      scU32(policy.startHour),
      scU32(policy.endHour),
      scAddressVec(policy.allowedRecipients),
      scBool(input.active),
    ],
    payload: payload as unknown as Record<string, unknown>,
    summary: "Update the on-chain spending policy",
  });
}
