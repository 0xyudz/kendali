import {
  BASE_FEE,
  Horizon,
  Keypair,
  Operation,
  Transaction,
  TransactionBuilder,
  rpc,
  xdr,
  type Account,
} from "@stellar/stellar-sdk";
import { getConfig } from "../config";
import { AppError } from "../http";
import { contractErrorCode, describeContractError, mapSimulationError, type ContractKind } from "./errors";

let cachedRpc: { url: string; server: rpc.Server } | null = null;
let cachedHorizon: { url: string; server: Horizon.Server } | null = null;

export function getRpcServer(): rpc.Server {
  const { rpcUrl } = getConfig().stellar;
  if (!cachedRpc || cachedRpc.url !== rpcUrl) {
    cachedRpc = {
      url: rpcUrl,
      server: new rpc.Server(rpcUrl, {
        allowHttp: rpcUrl.startsWith("http://"),
        timeout: 20_000,
      }),
    };
  }
  return cachedRpc.server;
}

export function getHorizonServer(): Horizon.Server {
  const { horizonUrl } = getConfig().stellar;
  if (!cachedHorizon || cachedHorizon.url !== horizonUrl) {
    cachedHorizon = {
      url: horizonUrl,
      server: new Horizon.Server(horizonUrl),
    };
  }
  return cachedHorizon.server;
}

export function resetStellarClients(): void {
  cachedRpc = null;
  cachedHorizon = null;
}

export function networkPassphrase(): string {
  return getConfig().stellar.networkPassphrase;
}

export function isRpcUnavailableError(error: unknown): boolean {
  if (error instanceof AppError) return false;
  const message = error instanceof Error ? error.message : String(error);
  return /ECONN|ETIMEDOUT|ENOTFOUND|EAI_AGAIN|socket|network|timeout|fetch failed|502|503|504/i.test(
    message,
  );
}

export function rpcUnavailable(cause?: unknown): AppError {
  const message = cause instanceof Error ? cause.message : cause ? String(cause) : undefined;
  return new AppError(
    503,
    "RPC_UNAVAILABLE",
    "Could not reach the Stellar RPC network. Check your connection and try again.",
    { details: message ? { cause: message.slice(0, 300) } : undefined },
  );
}

export function horizonUnavailable(cause?: unknown): AppError {
  const message = cause instanceof Error ? cause.message : cause ? String(cause) : undefined;
  return new AppError(
    503,
    "HORIZON_UNAVAILABLE",
    "Could not reach Stellar Horizon. Check your connection and try again.",
    { details: message ? { cause: message.slice(0, 300) } : undefined },
  );
}

export async function getRpcAccount(address: string): Promise<Account> {
  try {
    return await getRpcServer().getAccount(address);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    if (/not found|does not exist|missing|no account/i.test(message)) {
      throw new AppError(
        400,
        "ACCOUNT_NOT_FUNDED",
        "This Stellar account does not exist on the configured network yet. Fund it with at least 1 XLM first.",
      );
    }
    throw rpcUnavailable(error);
  }
}

export interface SimulationSuccess {
  retval: xdr.ScVal;
  raw: rpc.Api.SimulateTransactionSuccessResponse;
}

/**
 * Runs a read-only contract call through simulation. View functions do not
 * require signatures, but the source account must exist on the network.
 */
export async function simulateViewWithAccount(
  account: Account,
  contractId: string,
  method: string,
  args: xdr.ScVal[],
  kind: ContractKind = "treasury",
): Promise<SimulationSuccess> {
  const tx = new TransactionBuilder(account, {
    fee: BASE_FEE,
    networkPassphrase: networkPassphrase(),
  })
    .addOperation(
      Operation.invokeContractFunction({
        contract: contractId,
        function: method,
        args,
      }),
    )
    .setTimeout(30)
    .build();

  let simulation: rpc.Api.SimulateTransactionResponse;
  try {
    simulation = await getRpcServer().simulateTransaction(tx);
  } catch (error) {
    throw rpcUnavailable(error);
  }
  if (rpc.Api.isSimulationError(simulation)) {
    throw mapSimulationError(simulation.error, kind);
  }
  const success = simulation as rpc.Api.SimulateTransactionSuccessResponse;
  if (!success.result?.retval) {
    throw new AppError(
      502,
      "UNEXPECTED_CHAIN_RESPONSE",
      `The contract call "${method}" did not return a value.`,
    );
  }
  return { retval: success.result.retval, raw: success };
}

export async function simulateView(
  contractId: string,
  method: string,
  args: xdr.ScVal[],
  sourceAddress: string,
  kind: ContractKind = "treasury",
): Promise<SimulationSuccess> {
  const account = await getRpcAccount(sourceAddress);
  return simulateViewWithAccount(account, contractId, method, args, kind);
}

export interface PreparedContractCall {
  xdr: string;
  hash: string;
  expiresAt: Date;
  fee: string;
}

/**
 * Builds, simulates and prepares a contract invocation for wallet signing.
 * Nothing is submitted here; the prepared XDR is persisted by the caller and
 * later verified against the exact transaction hash on submission.
 */
export async function prepareContractCall(params: {
  sourceAddress: string;
  contractId: string;
  method: string;
  args: xdr.ScVal[];
  kind?: ContractKind;
  timeoutSeconds?: number;
}): Promise<PreparedContractCall> {
  const timeoutSeconds = params.timeoutSeconds ?? 300;
  const account = await getRpcAccount(params.sourceAddress);
  const tx = new TransactionBuilder(account, {
    fee: BASE_FEE,
    networkPassphrase: networkPassphrase(),
  })
    .addOperation(
      Operation.invokeContractFunction({
        contract: params.contractId,
        function: params.method,
        args: params.args,
      }),
    )
    .setTimeout(timeoutSeconds)
    .build();

  let simulation: rpc.Api.SimulateTransactionResponse;
  try {
    simulation = await getRpcServer().simulateTransaction(tx);
  } catch (error) {
    throw rpcUnavailable(error);
  }
  if (rpc.Api.isSimulationError(simulation)) {
    throw mapSimulationError(simulation.error, params.kind ?? "treasury");
  }

  let prepared: Transaction | import("@stellar/stellar-sdk").FeeBumpTransaction;
  try {
    prepared = await getRpcServer().prepareTransaction(tx);
  } catch (error) {
    if (isRpcUnavailableError(error)) throw rpcUnavailable(error);
    const message = error instanceof Error ? error.message : String(error);
    throw mapSimulationError(message, params.kind ?? "treasury");
  }
  if (!(prepared instanceof Transaction)) {
    throw new AppError(502, "PREPARE_FAILED", "The network returned an unexpected transaction type.");
  }

  const maxTime = prepared.timeBounds ? Number(prepared.timeBounds.maxTime) : 0;
  const expiresAt =
    Number.isFinite(maxTime) && maxTime > 0
      ? new Date(maxTime * 1000)
      : new Date(Date.now() + timeoutSeconds * 1000);

  return {
    xdr: prepared.toXDR(),
    hash: Buffer.from(prepared.hash()).toString("hex"),
    expiresAt,
    fee: String(prepared.fee),
  };
}

/**
 * Parses a signed XDR envelope and confirms it is a plain transaction for the
 * configured network.
 */
export function parseSignedTransaction(signedXdr: string): Transaction {
  let parsed: Transaction | import("@stellar/stellar-sdk").FeeBumpTransaction;
  try {
    parsed = TransactionBuilder.fromXDR(signedXdr, networkPassphrase());
  } catch {
    throw new AppError(400, "INVALID_SIGNED_TRANSACTION", "The signed transaction could not be decoded.");
  }
  if (!(parsed instanceof Transaction)) {
    throw new AppError(400, "INVALID_SIGNED_TRANSACTION", "Fee-bump transactions are not supported.");
  }
  return parsed;
}

export function verifySignature(tx: Transaction, signerAddress: string): boolean {
  let keypair: Keypair;
  try {
    keypair = Keypair.fromPublicKey(signerAddress);
  } catch {
    return false;
  }
  const hash = Buffer.from(tx.hash());
  return tx.signatures.some((decorated) => {
    try {
      return keypair.verify(hash, decorated.signature.toBytes());
    } catch {
      return false;
    }
  });
}

const TX_RESULT_MESSAGES: Record<string, string> = {
  txBadSeq: "The transaction sequence number is stale. Prepare the action again.",
  txTooLate: "The transaction expired before it could be included in a ledger.",
  txTooEarly: "The transaction is not valid yet.",
  txInsufficientFee: "The network fee was too low. Please try again.",
  txBadAuth: "The transaction authorization failed.",
  txInsufficientBalance: "The account does not have enough XLM to cover fees and reserves.",
  txNoAccount: "The source account does not exist on this network.",
  txSorobanInvalid: "The Soroban transaction was rejected by the network.",
  txMalformed: "The transaction was malformed.",
};

function extractFromDiagnosticEvents(events: xdr.DiagnosticEvent[] | undefined): number | null {
  for (const event of events ?? []) {
    try {
      const data = event.event.body.v0.data;
      if (data.type === "scvError" && data.error.type === "sceContract") {
        return data.error.contractCode;
      }
    } catch {
      // Ignore events that are not contract errors and keep looking.
    }
  }
  return null;
}

function describeTxFailure(txResult: xdr.TransactionResult): string {
  const result = txResult.result;
  if (TX_RESULT_MESSAGES[result.type]) return TX_RESULT_MESSAGES[result.type];
  if (result.type === "txFailed") {
    const first = result.results[0];
    if (first && first.type === "opInner" && first.tr.type === "invokeHostFunction") {
      const invoke = first.tr.invokeHostFunctionResult;
      if (invoke.type === "invokeHostFunctionTrapped") {
        return "The contract call failed on-chain.";
      }
    }
  }
  return `The transaction failed on-chain (${result.type}).`;
}

export function failureReasonFromResult(
  result: rpc.Api.GetFailedTransactionResponse,
  kind: ContractKind,
): string {
  const diagnosticCode = extractFromDiagnosticEvents(result.diagnosticEventsXdr);
  if (diagnosticCode !== null) {
    const known = describeContractError(diagnosticCode, kind);
    if (known) return known.message;
  }
  try {
    return describeTxFailure(result.resultXdr);
  } catch {
    return "The transaction failed on-chain.";
  }
}

export function failureReasonFromSendError(
  response: rpc.Api.SendTransactionResponse,
  kind: ContractKind,
): string {
  const diagnosticCode = extractFromDiagnosticEvents(response.diagnosticEvents);
  if (diagnosticCode !== null) {
    const known = describeContractError(diagnosticCode, kind);
    if (known) return known.message;
  }
  if (response.errorResult) {
    try {
      return describeTxFailure(response.errorResult).replace(
        "failed on-chain",
        "rejected by the network",
      );
    } catch {
      // fall through
    }
  }
  return "The network rejected the transaction.";
}

export { contractErrorCode };
