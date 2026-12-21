import { DomainError } from "./errors";

export const PAYMENT_STATUS = {
  DRAFT: "DRAFT",
  PENDING_APPROVAL: "PENDING_APPROVAL",
  APPROVED: "APPROVED",
  SUBMITTED: "SUBMITTED",
  CONFIRMED: "CONFIRMED",
  FAILED: "FAILED",
  REJECTED: "REJECTED",
  EXPIRED: "EXPIRED",
} as const;

export type PaymentStatus =
  (typeof PAYMENT_STATUS)[keyof typeof PAYMENT_STATUS];

const TRANSITIONS: Record<PaymentStatus, readonly PaymentStatus[]> = {
  DRAFT: ["PENDING_APPROVAL", "REJECTED"],
  PENDING_APPROVAL: ["APPROVED", "SUBMITTED", "REJECTED", "EXPIRED"],
  APPROVED: ["SUBMITTED", "REJECTED", "EXPIRED"],
  SUBMITTED: ["CONFIRMED", "FAILED"],
  CONFIRMED: [],
  FAILED: [],
  REJECTED: [],
  EXPIRED: [],
};

export function canTransition(from: PaymentStatus, to: PaymentStatus): boolean {
  return TRANSITIONS[from]?.includes(to) ?? false;
}

export function assertTransition(
  from: PaymentStatus,
  to: PaymentStatus,
): void {
  if (!canTransition(from, to)) {
    throw new DomainError(
      "INVALID_PAYMENT_TRANSITION",
      `Payment cannot move from ${from} to ${to}.`,
    );
  }
}

export function isTerminalStatus(status: PaymentStatus): boolean {
  return TRANSITIONS[status]?.length === 0;
}

export function isOpenStatus(status: PaymentStatus): boolean {
  return (
    status === PAYMENT_STATUS.DRAFT ||
    status === PAYMENT_STATUS.PENDING_APPROVAL ||
    status === PAYMENT_STATUS.APPROVED
  );
}

export function isExpired(
  expiresAt: Date | null | undefined,
  now = new Date(),
): boolean {
  return expiresAt != null && expiresAt.getTime() <= now.getTime();
}

export const PAYMENT_SOURCE = {
  OWNER: "OWNER",
  AI: "AI",
  AGENT: "AGENT",
} as const;

export type PaymentSource =
  (typeof PAYMENT_SOURCE)[keyof typeof PAYMENT_SOURCE];

export interface AgentMandate {
  active: boolean;
  canExecute: boolean;
  perTxLimit: bigint;
  dailyLimit: bigint;
  dailySpent: bigint;
}

export type AgentViolationCode =
  | "AGENT_INACTIVE"
  | "AGENT_EXECUTION_DISABLED"
  | "AGENT_PER_TX_LIMIT"
  | "AGENT_DAILY_LIMIT";

export interface AgentViolation {
  code: AgentViolationCode;
  message: string;
}

export function evaluateAgentMandate(
  mandate: AgentMandate,
  amount: bigint,
): AgentViolation[] {
  const violations: AgentViolation[] = [];
  if (!mandate.active) {
    violations.push({
      code: "AGENT_INACTIVE",
      message: "The agent is paused or revoked.",
    });
  }
  if (!mandate.canExecute) {
    violations.push({
      code: "AGENT_EXECUTION_DISABLED",
      message: "This agent may propose payments but cannot execute them.",
    });
  }
  if (amount > mandate.perTxLimit) {
    violations.push({
      code: "AGENT_PER_TX_LIMIT",
      message: "Amount exceeds the agent's per-transaction mandate.",
    });
  }
  if (mandate.dailySpent + amount > mandate.dailyLimit) {
    violations.push({
      code: "AGENT_DAILY_LIMIT",
      message: "Amount exceeds the agent's remaining daily mandate.",
    });
  }
  return violations;
}
