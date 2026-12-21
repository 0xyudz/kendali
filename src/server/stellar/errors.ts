import { AppError } from "../http";

export type ContractKind = "treasury" | "factory";

const TREASURY_ERRORS: Record<number, { name: string; message: string }> = {
  1: { name: "Unauthorized", message: "This account is not authorized to perform that action." },
  2: { name: "InvalidAmount", message: "The amount is invalid." },
  3: {
    name: "PolicyInactive",
    message: "The spending policy is inactive. Enable it before sending payments.",
  },
  4: {
    name: "Paused",
    message: "The treasury is paused. Unpause it before sending payments.",
  },
  5: { name: "PerTxLimitExceeded", message: "The amount exceeds the per-transaction limit." },
  6: { name: "DailyLimitExceeded", message: "The amount exceeds the remaining daily limit." },
  7: {
    name: "RecipientNotAllowed",
    message: "The recipient is not on the allowed recipients list.",
  },
  8: {
    name: "OutsideAllowedHours",
    message: "The current UTC time is outside the allowed payment window.",
  },
  9: {
    name: "ApprovalRequired",
    message: "This payment is at or above the approval threshold and must be executed by the owner.",
  },
  10: { name: "AgentInactive", message: "The agent is inactive on-chain." },
  11: {
    name: "AgentLimitExceeded",
    message: "The amount exceeds the agent's on-chain spending mandate.",
  },
  12: {
    name: "DuplicatePayment",
    message: "This payment reference has already been executed on-chain.",
  },
  13: { name: "InsufficientBalance", message: "The treasury balance is insufficient." },
  14: { name: "InvalidPolicy", message: "The policy configuration is invalid." },
  15: { name: "InvalidAllocation", message: "The allocation rules are invalid." },
  16: { name: "NoAllocationRules", message: "No allocation rules are configured." },
  17: { name: "TooManyRecipients", message: "Too many allowed recipients (maximum 50)." },
  18: {
    name: "InvalidDescription",
    message: "The payment description must be 140 characters or fewer.",
  },
  19: {
    name: "AgentExecutionDisabled",
    message: "This agent does not have execution permission on-chain.",
  },
  20: { name: "InvalidReference", message: "The payment reference is invalid." },
};

const FACTORY_ERRORS: Record<number, { name: string; message: string }> = {
  1: { name: "SaltAlreadyUsed", message: "This treasury deployment salt has already been used." },
  2: { name: "InvalidWasmHash", message: "The factory's treasury Wasm hash is invalid." },
  3: {
    name: "TreasuryAlreadyExists",
    message: "A treasury already exists for this account. Only one treasury per owner is allowed.",
  },
};

export function contractErrorCode(message: string): number | null {
  const match = /Error\(Contract,\s*#(\d+)\)/.exec(message);
  if (!match) return null;
  const code = Number(match[1]);
  return Number.isInteger(code) ? code : null;
}

export function describeContractError(
  code: number,
  kind: ContractKind,
): { name: string; message: string } | null {
  if (kind === "factory") return FACTORY_ERRORS[code] ?? null;
  return TREASURY_ERRORS[code] ?? null;
}

function truncate(value: string, max = 600): string {
  return value.length > max ? `${value.slice(0, max)}…` : value;
}

/**
 * Converts a Soroban simulation error into a user-facing AppError. Contract
 * error codes are decoded using the enum in the deployed Rust contracts.
 */
export function mapSimulationError(rawError: string, kind: ContractKind): AppError {
  const code = contractErrorCode(rawError);
  if (code !== null) {
    const known = describeContractError(code, kind);
    if (known) {
      return new AppError(
        422,
        "CONTRACT_REJECTED",
        known.message,
        { details: { contractError: known.name, contractCode: code } },
      );
    }
  }

  // `Error(WasmVm, MissingValue)` is how the Soroban host reports a function
  // that the deployed Wasm does not export. It happens when a contract was
  // deployed from an older build than the one this app was written against
  // (for example a treasury created before the TTL keeper entrypoints existed),
  // and it is not the same as a missing storage entry, which reports
  // `Error(Storage, MissingValue)`.
  if (/Error\(WasmVm,\s*MissingValue\)/.test(rawError)) {
    return new AppError(
      422,
      "CONTRACT_ENTRYPOINT_MISSING",
      "This contract was deployed from an older build and does not expose that function. Kendali cannot perform this operation on it.",
      { details: { raw: truncate(rawError) } },
    );
  }

  const lower = rawError.toLowerCase();
  if (lower.includes("trustline") || lower.includes("trust line")) {
    return new AppError(
      422,
      "ASSET_TRUSTLINE_MISSING",
      "The signing account needs a trustline for this asset before it can move funds. Add the asset in your wallet first.",
      { details: { raw: truncate(rawError) } },
    );
  }
  if (
    lower.includes("balance is not sufficient") ||
    lower.includes("insufficient balance") ||
    lower.includes("underfunded")
  ) {
    return new AppError(
      422,
      "INSUFFICIENT_BALANCE",
      "The signing account does not have enough of this asset or enough XLM to cover fees and reserves.",
      { details: { raw: truncate(rawError) } },
    );
  }
  if (lower.includes("account not found") || lower.includes("does not exist")) {
    return new AppError(
      400,
      "ACCOUNT_NOT_FUNDED",
      "This Stellar account does not exist on the configured network yet. Fund it with at least 1 XLM first.",
    );
  }

  const firstLine = rawError.split("\n").find((line) => line.trim().length > 0)?.trim() ?? rawError;
  return new AppError(
    422,
    "SIMULATION_FAILED",
    `The transaction would fail on-chain: ${truncate(firstLine, 240)}`,
    { details: { raw: truncate(rawError) } },
  );
}
