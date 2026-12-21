import { apiFetch, ApiError } from "./api";
import type { ActionResultDTO, PreparedActionDTO } from "./dto";
import { signWithWallet } from "./wallet";

export interface ActionFlowProgress {
  stage: "signing" | "submitting" | "confirming" | "done";
  message: string;
}

export interface PreparedActionFlowOptions {
  /** Stellar account that must sign the transaction. */
  address: string;
  /** API path that accepts { signedXdr } and returns ActionResultDTO. */
  submitPath: string;
  /** Builds the API path used to poll the action state. */
  getPath: (actionId: string) => string;
  /** Overrides the network passphrase embedded in the prepared action. */
  networkPassphrase?: string;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export async function pollActionResult(
  actionId: string,
  getPath: (actionId: string) => string,
  onProgress?: (progress: ActionFlowProgress) => void,
  options: { attempts?: number; intervalMs?: number } = {},
): Promise<ActionResultDTO> {
  const attempts = options.attempts ?? 15;
  const intervalMs = options.intervalMs ?? 1600;
  let latest = await apiFetch<ActionResultDTO>(getPath(actionId));
  let remaining = attempts;
  while ((latest.status === "SUBMITTED" || latest.status === "SUBMITTING") && remaining > 0) {
    remaining -= 1;
    await sleep(intervalMs);
    onProgress?.({
      stage: "confirming",
      message: "Transaction submitted. Waiting for ledger confirmation…",
    });
    try {
      latest = await apiFetch<ActionResultDTO>(getPath(actionId));
    } catch {
      // Transient polling error: keep trying until attempts run out.
    }
  }
  return latest;
}

/**
 * Full client-side flow for a prepared action: wallet signature, submission to
 * the Kendali API, and polling until the action reaches a final status.
 */
export async function runPreparedAction(
  action: PreparedActionDTO,
  options: PreparedActionFlowOptions,
  onProgress?: (progress: ActionFlowProgress) => void,
): Promise<ActionResultDTO> {
  onProgress?.({
    stage: "signing",
    message: "Waiting for your signature in the Stellar wallet…",
  });

  const signedXdr = await signWithWallet(action.xdr, {
    networkPassphrase: options.networkPassphrase ?? action.networkPassphrase,
    address: options.address,
  });

  onProgress?.({
    stage: "submitting",
    message: "Submitting the signed transaction to Stellar…",
  });

  let result: ActionResultDTO;
  try {
    result = await apiFetch<ActionResultDTO>(options.submitPath, {
      method: "POST",
      body: { signedXdr },
    });
  } catch (error) {
    // The response may be lost after the network accepted the transaction.
    // Check the action state before surfacing the error.
    if (error instanceof ApiError && (error.status === 0 || error.status >= 500)) {
      try {
        const recovered = await pollActionResult(action.actionId, options.getPath, onProgress, {
          attempts: 4,
          intervalMs: 1500,
        });
        if (recovered.status !== "PREPARED" && recovered.status !== "EXPIRED") {
          return recovered;
        }
      } catch {
        // Fall through to the original error.
      }
    }
    throw error;
  }

  if (result.status === "SUBMITTED" || result.status === "SUBMITTING") {
    result = await pollActionResult(action.actionId, options.getPath, onProgress);
  }

  onProgress?.({
    stage: "done",
    message:
      result.status === "CONFIRMED"
        ? "Confirmed on the Stellar network."
        : result.error ?? `Transaction ${result.status.toLowerCase().replace(/_/g, " ")}.`,
  });

  return result;
}

export function isConfirmed(result: ActionResultDTO | null): boolean {
  return result?.status === "CONFIRMED";
}
