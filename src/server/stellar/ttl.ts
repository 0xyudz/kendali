import {
  BASE_FEE,
  Contract,
  Operation,
  SorobanDataBuilder,
  Transaction,
  TransactionBuilder,
  rpc,
  xdr,
} from "@stellar/stellar-sdk";
import type { ContractTtlStateDTO } from "@/lib/dto";
import { AppError } from "../http";
import {
  getRpcAccount,
  getRpcServer,
  networkPassphrase,
  prepareContractCall,
  prepareRestoreForCall,
  prepareRestoreTransaction,
  rpcUnavailable,
  type PreparedContractCall,
} from "./client";
import { mapSimulationError } from "./errors";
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
  kind: "RESTORE_STATE" | "EXTEND_TTL" | "EXTEND_FOOTPRINT_TTL";
  method: string;
  /** True when the contract instance was archived and had to be restored first. */
  restored: boolean;
  /**
   * False when the deployed treasury Wasm predates the permissionless keeper
   * entrypoints, so the renewal extends only the contract instance TTL through
   * the network-level footprint operation.
   */
  keeperSupported: boolean;
}

/**
 * Ledgers the instance entry is extended to when the contract itself has no
 * keeper entrypoint. Matches `INSTANCE_TTL_EXTEND_TO` in the treasury contract.
 */
const EXTEND_FOOTPRINT_TTL_LEDGERS = 518_400;

/**
 * Extends the contract instance TTL with the network-level
 * `extendFootprintTtl` operation. This is permissionless, needs no contract
 * entrypoint, and is the only renewal available for treasuries deployed from a
 * Wasm that predates `extend_instance_ttl` / `renew_executed_refs`.
 */
async function prepareFootprintExtension(params: {
  ownerAddress: string;
  contractId: string;
  timeoutSeconds?: number;
}): Promise<{ prepared: PreparedContractCall; restored: boolean }> {
  const timeoutSeconds = params.timeoutSeconds ?? 300;
  const account = await getRpcAccount(params.ownerAddress);
  const contract = new Contract(params.contractId);
  // `ExtendFootprintTtl` only extends entries placed in the READ-ONLY
  // footprint. Putting the contract instance in the read-write footprint is
  // accepted by simulation and confirms on-chain, but extends nothing.
  const sorobanData = new SorobanDataBuilder()
    .setFootprint([contract.getFootprint()], [])
    .build();
  const tx = new TransactionBuilder(account, {
    fee: BASE_FEE,
    networkPassphrase: networkPassphrase(),
  })
    .setSorobanData(sorobanData)
    .addOperation(Operation.extendFootprintTtl({ extendTo: EXTEND_FOOTPRINT_TTL_LEDGERS }))
    .setTimeout(timeoutSeconds)
    .build();

  let simulation: rpc.Api.SimulateTransactionResponse;
  try {
    simulation = await getRpcServer().simulateTransaction(tx);
  } catch (error) {
    throw rpcUnavailable(error);
  }
  if (rpc.Api.isSimulationError(simulation)) {
    throw mapSimulationError(simulation.error, "treasury");
  }
  if (rpc.Api.isSimulationRestore(simulation)) {
    // The instance entry is archived; restoring it is the first step and the
    // owner can renew again once it is live.
    const restored = await prepareRestoreTransaction({
      sourceAddress: params.ownerAddress,
      contractId: params.contractId,
      restoreTransactionData: simulation.restorePreamble.transactionData.build(),
      timeoutSeconds,
    });
    return { prepared: restored, restored: true };
  }

  let prepared: Transaction;
  try {
    prepared = await getRpcServer().prepareTransaction(tx);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    throw mapSimulationError(message, "treasury");
  }
  if (!(prepared instanceof Transaction)) {
    throw new AppError(502, "PREPARE_FAILED", "The network returned an unexpected transaction type.");
  }
  const maxTime = prepared.timeBounds ? Number(prepared.timeBounds.maxTime) : 0;
  return {
    prepared: {
      xdr: prepared.toXDR(),
      hash: Buffer.from(prepared.hash()).toString("hex"),
      expiresAt:
        Number.isFinite(maxTime) && maxTime > 0
          ? new Date(maxTime * 1000)
          : new Date(Date.now() + timeoutSeconds * 1000),
      fee: String(prepared.fee),
    },
    restored: false,
  };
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
 *
 * Older treasury Wasm: contracts deployed before the keeper entrypoints existed
 * report `Error(WasmVm, MissingValue)` for `renew_executed_refs`. Those are
 * renewed with the network-level `extendFootprintTtl` operation, which extends
 * the instance TTL without calling into the contract. Replay-protection
 * reference TTLs cannot be renewed on such contracts because no entrypoint can
 * extend them; that limitation is reported to the caller.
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
    return {
      prepared,
      kind: "EXTEND_TTL",
      method: "renew_executed_refs",
      restored: false,
      keeperSupported: true,
    };
  } catch (error) {
    if (error instanceof AppError && error.code === "CONTRACT_STATE_ARCHIVED") {
      archivedError = error;
    } else if (error instanceof AppError && error.code === "CONTRACT_ENTRYPOINT_MISSING") {
      // The deployed Wasm predates the keeper entrypoints. Fall back to the
      // network-level footprint extension so the owner can still keep the
      // treasury alive.
      const extension = await prepareFootprintExtension({
        ownerAddress: params.ownerAddress,
        contractId: params.contractId,
      });
      return {
        prepared: extension.prepared,
        kind: extension.restored ? "RESTORE_STATE" : "EXTEND_FOOTPRINT_TTL",
        method: extension.restored ? "restoreFootprint" : "extendFootprintTtl",
        restored: extension.restored,
        keeperSupported: false,
      };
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
  return {
    prepared: restore,
    kind: "RESTORE_STATE",
    method: "restoreFootprint",
    restored: true,
    keeperSupported: true,
  };
}
