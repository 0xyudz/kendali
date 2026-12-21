import { describe, expect, it } from "vitest";
import { DomainError } from "@/domain/errors";
import {
  assertTransition,
  canTransition,
  evaluateAgentMandate,
  isExpired,
  isOpenStatus,
  isTerminalStatus,
  PAYMENT_STATUS,
  type AgentMandate,
  type PaymentStatus,
} from "@/domain/payment";

describe("payment status transitions", () => {
  it("allows only the defined transitions", () => {
    expect(canTransition("PENDING_APPROVAL", "APPROVED")).toBe(true);
    expect(canTransition("PENDING_APPROVAL", "SUBMITTED")).toBe(true);
    expect(canTransition("APPROVED", "SUBMITTED")).toBe(true);
    expect(canTransition("SUBMITTED", "CONFIRMED")).toBe(true);
    expect(canTransition("SUBMITTED", "FAILED")).toBe(true);
    expect(canTransition("PENDING_APPROVAL", "REJECTED")).toBe(true);
    expect(canTransition("APPROVED", "REJECTED")).toBe(true);
    expect(canTransition("PENDING_APPROVAL", "EXPIRED")).toBe(true);
    expect(canTransition("APPROVED", "EXPIRED")).toBe(true);

    expect(canTransition("CONFIRMED", "SUBMITTED")).toBe(false);
    expect(canTransition("FAILED", "APPROVED")).toBe(false);
    expect(canTransition("REJECTED", "APPROVED")).toBe(false);
    expect(canTransition("EXPIRED", "APPROVED")).toBe(false);
    expect(canTransition("PENDING_APPROVAL", "CONFIRMED")).toBe(false);
  });

  it("throws a DomainError for forbidden transitions", () => {
    expect(() => assertTransition("CONFIRMED", "FAILED")).toThrow(DomainError);
    try {
      assertTransition("DRAFT", "CONFIRMED");
    } catch (error) {
      expect((error as DomainError).code).toBe("INVALID_PAYMENT_TRANSITION");
    }
    expect(() => assertTransition("APPROVED", "SUBMITTED")).not.toThrow();
  });

  it("classifies terminal and open statuses", () => {
    const terminal: PaymentStatus[] = ["CONFIRMED", "FAILED", "REJECTED", "EXPIRED"];
    const open: PaymentStatus[] = ["DRAFT", "PENDING_APPROVAL", "APPROVED"];
    for (const status of terminal) {
      expect(isTerminalStatus(status)).toBe(true);
      expect(isOpenStatus(status)).toBe(false);
    }
    for (const status of open) {
      expect(isOpenStatus(status)).toBe(true);
      expect(isTerminalStatus(status)).toBe(false);
    }
    expect(isOpenStatus("SUBMITTED")).toBe(false);
    expect(isTerminalStatus("SUBMITTED")).toBe(false);
  });

  it("detects expired proposals", () => {
    const now = new Date("2026-06-15T12:00:00Z");
    expect(isExpired(new Date("2026-06-15T11:59:59Z"), now)).toBe(true);
    expect(isExpired(new Date("2026-06-15T12:00:00Z"), now)).toBe(true);
    expect(isExpired(new Date("2026-06-15T12:00:01Z"), now)).toBe(false);
    expect(isExpired(null, now)).toBe(false);
    expect(isExpired(undefined, now)).toBe(false);
  });
});

describe("evaluateAgentMandate", () => {
  const TOKEN = 10_000_000n;
  function mandate(overrides: Partial<AgentMandate> = {}): AgentMandate {
    return {
      active: true,
      canExecute: true,
      perTxLimit: 10n * TOKEN,
      dailyLimit: 50n * TOKEN,
      dailySpent: 0n,
      ...overrides,
    };
  }

  it("passes when the agent is active, can execute and stays within limits", () => {
    expect(evaluateAgentMandate(mandate(), 10n * TOKEN)).toEqual([]);
    expect(evaluateAgentMandate(mandate({ dailySpent: 40n * TOKEN }), 10n * TOKEN)).toEqual([]);
  });

  it("reports every violation that applies", () => {
    const violations = evaluateAgentMandate(
      mandate({ active: false, canExecute: false, dailySpent: 45n * TOKEN }),
      10n * TOKEN + 1n,
    );
    expect(violations.map((v) => v.code)).toEqual([
      "AGENT_INACTIVE",
      "AGENT_EXECUTION_DISABLED",
      "AGENT_PER_TX_LIMIT",
      "AGENT_DAILY_LIMIT",
    ]);
  });

  it("flags each individual violation", () => {
    expect(evaluateAgentMandate(mandate({ active: false }), TOKEN).map((v) => v.code)).toEqual([
      "AGENT_INACTIVE",
    ]);
    expect(evaluateAgentMandate(mandate({ canExecute: false }), TOKEN).map((v) => v.code)).toEqual([
      "AGENT_EXECUTION_DISABLED",
    ]);
    expect(evaluateAgentMandate(mandate(), 10n * TOKEN + 1n).map((v) => v.code)).toEqual([
      "AGENT_PER_TX_LIMIT",
    ]);
    expect(
      evaluateAgentMandate(mandate({ dailySpent: 50n * TOKEN }), TOKEN).map((v) => v.code),
    ).toEqual(["AGENT_DAILY_LIMIT"]);
  });

  it("matches the payment status constants", () => {
    expect(PAYMENT_STATUS.PENDING_APPROVAL).toBe("PENDING_APPROVAL");
    expect(PAYMENT_STATUS.CONFIRMED).toBe("CONFIRMED");
  });
});
