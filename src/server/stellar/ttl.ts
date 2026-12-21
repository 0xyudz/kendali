import { Contract, xdr } from "@stellar/stellar-sdk";
import type { ContractTtlStateDTO } from "@/lib/dto";
import { AppError } from "../http";
import {
  getRpcServer,
  prepareContractCall,
  prepareRestoreForCall,
  rpcUnavailable,
  type PreparedContractCall,
} from "./client";
import { scBytesHex } from "./encoding";

/**
 * Mirrors the constants in `contracts/kendali-treasury`. The contract extends
 * its instance TTL when it is within the threshold, so the app warns the owner
 * before the network can archive the treasury state.
 */
export const INSTANCE_TTL_THRESHOLD_LEDGERS = 17_280;
export const RENEW_WHEN_REMAINING_LEDGERS = INSTANCE_TTL_THRESHOLD_LEDGERS * 2;

/** Approximate seconds per ledger on Stellar mainnet/testnet. */
const SECONDS_PER_LEDGER = 5;

/**
 * Reads the live-until ledger of a contract's instance entry directly from
 * Soroban RPC. This is the only reliable way to know when the network will
 * archive the treasury: the contract itself cannot report its own TTL once it
 * is gone.
 */
export async function readContractTtl(contractId: string): Promise<ContractTtlStateDTO> {
  const contract = new Contract(contractId);
  let response;
  try {
    response = await getRpcServer().getLedgerEntries(contract.getFootprint());
  } catch (error) {
    throw rpcUnavailable(error);
  }

  const latestLedger = response.latestLedger;
  const entry = response.entries[0];
  const liveUntilLedgerSeq = entry?.liveUntilLedgerSeq ?? null;
  const archived = !entry;
  const remainingLedgers =
    liveUntilLedgerSeq === null ? null : Math.max(0, liveUntilLedgerSeq - latestLedger);
  const remainingDays =
    remainingLedgers === null
      ? null
      : Math.round((remainingLedgers * SECONDS_PER_LEDGER) / 86_400);

  return {
    archived,
    liveUntilLedgerSeq,
    latestLedger,
    remainingLedgers,
    remainingDays,
    needsRenewal:
      archived ||
      (remainingLedgers !== null && remainingLedgers <= RENEW_WHEN_REMAINING_LEDGERS),
    fetchedAt: new Date().toISOString(),
  };
}

export interface RenewStateResult {
  prepared: PreparedContractCall;
  kind: "RESTORE_STATE" | "EXTEND_TTL";
  method: string;
  /** True when the contract instance was archived and had to be restored first. */
  restored: boolean;
}

/**
 * Builds the transaction that renews a treasury's on-chain state.
 *
 * Normal case: calls the permissionless keeper `renew_executed_refs`, which
 * extends the instance TTL and the replay-protection TTL of already-executed
 * payment references in one invocation.
 *
 * Archived case: the instance entry has been archived by the network, so the
 * keeper call cannot be simulated. A `restoreFootprint` transaction is built
 * instead; once it is signed and confirmed the treasury is usable again and the
 * owner can renew normally.
 */
export async function prepareRenewTreasuryState(params: {
  ownerAddress: string;
  contractId: string;
  executedRefs: string[];
}): Promise<RenewStateResult> {
  const args = [xdr.ScVal.scvVec(params.executedRefs.map((ref) => scBytesHex(ref)))];

  let archivedError: AppError | null = null;
  try {
    const prepared = await prepareContractCall({
      sourceAddress: params.ownerAddress,
      contractId: params.contractId,
      method: "renew_executed_refs",
      args,
    });
    return { prepared, kind: "EXTEND_TTL", method: "renew_executed_refs", restored: false };
  } catch (error) {
    if (error instanceof AppError && error.code === "CONTRACT_STATE_ARCHIVED") {
      archivedError = error;
    } else {
      throw error;
    }
  }

  // Archived: simulate the keeper call to obtain the restore preamble, then
  // build the permissionless restoreFootprint transaction for it.
  const restore = await prepareRestoreForCall({
    sourceAddress: params.ownerAddress,
    contractId: params.contractId,
    method: "extend_instance_ttl",
    args: [],
  });
  if (!restore) {
    throw (
      archivedError ??
      new AppError(
        409,
        "CONTRACT_STATE_ARCHIVED",
        "This contract's on-chain state is archived and could not be restored. Try again in a moment.",
      )
    );
  }
  return { prepared: restore, kind: "RESTORE_STATE", method: "restoreFootprint", restored: true };
}
