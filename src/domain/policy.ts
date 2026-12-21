import { DomainError } from "./errors";

export interface PolicySnapshot {
  perTxLimit: bigint;
  dailyLimit: bigint;
  approvalThreshold: bigint;
  startHour: number;
  endHour: number;
  allowedRecipients: string[];
  active: boolean;
  paused: boolean;
  dailySpent: bigint;
}

export type PolicyViolationCode =
  | "POLICY_INACTIVE"
  | "TREASURY_PAUSED"
  | "INVALID_AMOUNT"
  | "PER_TX_LIMIT"
  | "DAILY_LIMIT"
  | "RECIPIENT_NOT_ALLOWED"
  | "OUTSIDE_ALLOWED_HOURS";

export interface PolicyViolation {
  code: PolicyViolationCode;
  message: string;
}

export interface PolicyEvaluation {
  allowed: boolean;
  violations: PolicyViolation[];
  requiresOwnerApproval: boolean;
  remainingToday: bigint;
  hourUtc: number;
}

export interface PaymentEvaluationInput {
  policy: PolicySnapshot;
  recipient: string;
  amount: bigint;
  at?: Date;
}

export function utcHour(at: Date): number {
  return at.getUTCHours();
}

export function isWithinTimeWindow(
  startHour: number,
  endHour: number,
  hour: number,
): boolean {
  if (startHour === 0 && endHour === 24) {
    return true;
  }
  if (startHour < endHour) {
    return hour >= startHour && hour < endHour;
  }
  if (startHour > endHour) {
    return hour >= startHour || hour < endHour;
  }
  return false;
}

export function requiresOwnerApproval(
  policy: Pick<PolicySnapshot, "approvalThreshold">,
  amount: bigint,
): boolean {
  return policy.approvalThreshold <= 0n || amount >= policy.approvalThreshold;
}

export function evaluatePayment(
  input: PaymentEvaluationInput,
): PolicyEvaluation {
  const { policy, recipient, amount } = input;
  const at = input.at ?? new Date();
  const hourUtc = utcHour(at);
  const violations: PolicyViolation[] = [];

  if (!policy.active) {
    violations.push({
      code: "POLICY_INACTIVE",
      message: "The spending policy is inactive.",
    });
  }
  if (policy.paused) {
    violations.push({
      code: "TREASURY_PAUSED",
      message: "The treasury is paused.",
    });
  }
  if (amount <= 0n) {
    violations.push({
      code: "INVALID_AMOUNT",
      message: "Amount must be greater than zero.",
    });
  }
  if (amount > policy.perTxLimit) {
    violations.push({
      code: "PER_TX_LIMIT",
      message: "Amount exceeds the per-transaction limit.",
    });
  }
  if (policy.dailySpent + amount > policy.dailyLimit) {
    violations.push({
      code: "DAILY_LIMIT",
      message: "Amount exceeds the remaining daily limit.",
    });
  }
  if (
    policy.allowedRecipients.length > 0 &&
    !policy.allowedRecipients.includes(recipient)
  ) {
    violations.push({
      code: "RECIPIENT_NOT_ALLOWED",
      message: "Recipient is not on the allowed recipients list.",
    });
  }
  if (!isWithinTimeWindow(policy.startHour, policy.endHour, hourUtc)) {
    violations.push({
      code: "OUTSIDE_ALLOWED_HOURS",
      message: "Current UTC time is outside the policy's allowed window.",
    });
  }

  const remainingToday =
    policy.dailySpent >= policy.dailyLimit
      ? 0n
      : policy.dailyLimit - policy.dailySpent;

  return {
    allowed: violations.length === 0,
    violations,
    requiresOwnerApproval: requiresOwnerApproval(policy, amount),
    remainingToday,
    hourUtc,
  };
}

export interface PolicyInput {
  perTxLimit: bigint;
  dailyLimit: bigint;
  approvalThreshold: bigint;
  startHour: number;
  endHour: number;
  allowedRecipients: string[];
}

export function validatePolicyInput(
  input: PolicyInput,
  isValidAddress: (address: string) => boolean,
): PolicyInput {
  if (input.perTxLimit <= 0n) {
    throw new DomainError(
      "POLICY_PER_TX",
      "Per-transaction limit must be greater than zero.",
    );
  }
  if (input.dailyLimit <= 0n) {
    throw new DomainError(
      "POLICY_DAILY",
      "Daily limit must be greater than zero.",
    );
  }
  if (input.dailyLimit < input.perTxLimit) {
    throw new DomainError(
      "POLICY_DAILY",
      "Daily limit must be greater than or equal to the per-transaction limit.",
    );
  }
  if (input.approvalThreshold < 0n) {
    throw new DomainError(
      "POLICY_THRESHOLD",
      "Approval threshold cannot be negative.",
    );
  }
  if (
    !Number.isInteger(input.startHour) ||
    !Number.isInteger(input.endHour) ||
    input.startHour < 0 ||
    input.startHour > 23 ||
    input.endHour < 1 ||
    input.endHour > 24
  ) {
    throw new DomainError(
      "POLICY_HOURS",
      "Allowed hours must be a valid UTC window.",
    );
  }
  if (input.startHour === input.endHour) {
    throw new DomainError(
      "POLICY_HOURS",
      "Allowed hours must define a non-empty window.",
    );
  }
  if (input.allowedRecipients.length > 50) {
    throw new DomainError(
      "POLICY_RECIPIENTS",
      "At most 50 allowed recipients are supported.",
    );
  }

  const unique = Array.from(new Set(input.allowedRecipients.map((a) => a.trim())));
  for (const address of unique) {
    if (!isValidAddress(address)) {
      throw new DomainError(
        "POLICY_RECIPIENTS",
        `"${address}" is not a valid Stellar address.`,
      );
    }
  }

  return {
    ...input,
    allowedRecipients: unique,
  };
}

export function describeTimeWindow(startHour: number, endHour: number): string {
  if (startHour === 0 && endHour === 24) {
    return "24 hours (UTC)";
  }
  const format = (hour: number) => `${hour.toString().padStart(2, "0")}:00`;
  if (startHour < endHour) {
    return `${format(startHour)}–${format(endHour)} UTC`;
  }
  return `${format(startHour)}–${format(endHour)} UTC (overnight)`;
}
