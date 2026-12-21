import { describe, expect, it } from "vitest";
import { DomainError } from "@/domain/errors";
import {
  evaluatePayment,
  isWithinTimeWindow,
  requiresOwnerApproval,
  utcHour,
  validatePolicyInput,
  type PolicyInput,
  type PolicySnapshot,
} from "@/domain/policy";

const TOKEN = 10_000_000n;

function basePolicy(overrides: Partial<PolicySnapshot> = {}): PolicySnapshot {
  return {
    perTxLimit: 100n * TOKEN,
    dailyLimit: 500n * TOKEN,
    approvalThreshold: 250n * TOKEN,
    startHour: 0,
    endHour: 24,
    allowedRecipients: [],
    active: true,
    paused: false,
    dailySpent: 0n,
    ...overrides,
  };
}

const NOON_UTC = new Date(Date.UTC(2026, 5, 15, 12, 0, 0));

describe("isWithinTimeWindow", () => {
  it("handles regular daytime windows with an exclusive end hour", () => {
    expect(isWithinTimeWindow(9, 17, 9)).toBe(true);
    expect(isWithinTimeWindow(9, 17, 16)).toBe(true);
    expect(isWithinTimeWindow(9, 17, 17)).toBe(false);
    expect(isWithinTimeWindow(9, 17, 8)).toBe(false);
  });

  it("handles overnight windows that wrap past midnight", () => {
    expect(isWithinTimeWindow(22, 6, 22)).toBe(true);
    expect(isWithinTimeWindow(22, 6, 23)).toBe(true);
    expect(isWithinTimeWindow(22, 6, 0)).toBe(true);
    expect(isWithinTimeWindow(22, 6, 5)).toBe(true);
    expect(isWithinTimeWindow(22, 6, 6)).toBe(false);
    expect(isWithinTimeWindow(22, 6, 12)).toBe(false);
  });

  it("treats 00:00–24:00 as all day and equal bounds as empty", () => {
    expect(isWithinTimeWindow(0, 24, 0)).toBe(true);
    expect(isWithinTimeWindow(0, 24, 23)).toBe(true);
    expect(isWithinTimeWindow(5, 5, 5)).toBe(false);
  });
});

describe("requiresOwnerApproval", () => {
  it("requires approval at or above the threshold", () => {
    const policy = { approvalThreshold: 250n * TOKEN };
    expect(requiresOwnerApproval(policy, 250n * TOKEN - 1n)).toBe(false);
    expect(requiresOwnerApproval(policy, 250n * TOKEN)).toBe(true);
    expect(requiresOwnerApproval(policy, 250n * TOKEN + 1n)).toBe(true);
  });

  it("always requires approval when the threshold is zero", () => {
    expect(requiresOwnerApproval({ approvalThreshold: 0n }, 1n)).toBe(true);
  });
});

describe("evaluatePayment", () => {
  it("allows a payment within every limit below the approval threshold", () => {
    const result = evaluatePayment({
      policy: basePolicy(),
      recipient: "GRECIPIENT",
      amount: 100n * TOKEN,
      at: NOON_UTC,
    });
    expect(result.allowed).toBe(true);
    expect(result.violations).toEqual([]);
    expect(result.requiresOwnerApproval).toBe(false);
    expect(result.remainingToday).toBe(500n * TOKEN);
    expect(result.hourUtc).toBe(12);
  });

  it("flags owner approval exactly at the threshold", () => {
    const result = evaluatePayment({
      policy: basePolicy({ perTxLimit: 300n * TOKEN }),
      recipient: "GRECIPIENT",
      amount: 250n * TOKEN,
      at: NOON_UTC,
    });
    expect(result.allowed).toBe(true);
    expect(result.requiresOwnerApproval).toBe(true);
  });

  it("still enforces the per-transaction limit when approval is required", () => {
    const result = evaluatePayment({
      policy: basePolicy(),
      recipient: "GRECIPIENT",
      amount: 250n * TOKEN,
      at: NOON_UTC,
    });
    expect(result.allowed).toBe(false);
    expect(result.violations.map((v) => v.code)).toEqual(["PER_TX_LIMIT"]);
    expect(result.requiresOwnerApproval).toBe(true);
  });

  it("rejects amounts above the per-transaction limit", () => {
    const result = evaluatePayment({
      policy: basePolicy({ perTxLimit: 100n * TOKEN }),
      recipient: "GRECIPIENT",
      amount: 101n * TOKEN,
      at: NOON_UTC,
    });
    expect(result.allowed).toBe(false);
    expect(result.violations.map((v) => v.code)).toEqual(["PER_TX_LIMIT"]);
  });

  it("rejects amounts that exceed the remaining daily limit", () => {
    const result = evaluatePayment({
      policy: basePolicy({ dailySpent: 450n * TOKEN }),
      recipient: "GRECIPIENT",
      amount: 60n * TOKEN,
      at: NOON_UTC,
    });
    expect(result.allowed).toBe(false);
    expect(result.violations.map((v) => v.code)).toEqual(["DAILY_LIMIT"]);
    expect(result.remainingToday).toBe(50n * TOKEN);
  });

  it("allows a payment that exactly uses the remaining daily limit", () => {
    const result = evaluatePayment({
      policy: basePolicy({ dailySpent: 450n * TOKEN }),
      recipient: "GRECIPIENT",
      amount: 50n * TOKEN,
      at: NOON_UTC,
    });
    expect(result.allowed).toBe(true);
  });

  it("enforces the allowed recipients allowlist", () => {
    const policy = basePolicy({ allowedRecipients: ["GALLOWED"] });
    expect(
      evaluatePayment({ policy, recipient: "GALLOWED", amount: TOKEN, at: NOON_UTC }).allowed,
    ).toBe(true);
    const blocked = evaluatePayment({ policy, recipient: "GOTHER", amount: TOKEN, at: NOON_UTC });
    expect(blocked.allowed).toBe(false);
    expect(blocked.violations.map((v) => v.code)).toEqual(["RECIPIENT_NOT_ALLOWED"]);
  });

  it("reports paused, inactive, invalid amount and time-window violations together", () => {
    const result = evaluatePayment({
      policy: basePolicy({
        active: false,
        paused: true,
        startHour: 9,
        endHour: 17,
      }),
      recipient: "GRECIPIENT",
      amount: 0n,
      at: new Date(Date.UTC(2026, 5, 15, 3, 30, 0)),
    });
    expect(result.allowed).toBe(false);
    expect(result.violations.map((v) => v.code)).toEqual([
      "POLICY_INACTIVE",
      "TREASURY_PAUSED",
      "INVALID_AMOUNT",
      "OUTSIDE_ALLOWED_HOURS",
    ]);
    expect(result.hourUtc).toBe(3);
  });

  it("clamps remainingToday at zero when the daily limit is already exhausted", () => {
    const result = evaluatePayment({
      policy: basePolicy({ dailySpent: 600n * TOKEN }),
      recipient: "GRECIPIENT",
      amount: TOKEN,
      at: NOON_UTC,
    });
    expect(result.remainingToday).toBe(0n);
    expect(result.violations.map((v) => v.code)).toEqual(["DAILY_LIMIT"]);
  });

  it("uses UTC hours regardless of the local date representation", () => {
    expect(utcHour(new Date("2026-01-01T23:59:59Z"))).toBe(23);
    expect(utcHour(new Date("2026-01-01T00:00:00Z"))).toBe(0);
  });
});

describe("validatePolicyInput", () => {
  const isValid = (address: string) => /^G[A-Z0-9]{4,}$/.test(address);

  function validInput(overrides: Partial<PolicyInput> = {}): PolicyInput {
    return {
      perTxLimit: 100n * TOKEN,
      dailyLimit: 500n * TOKEN,
      approvalThreshold: 250n * TOKEN,
      startHour: 9,
      endHour: 17,
      allowedRecipients: [],
      ...overrides,
    };
  }

  function expectPolicyError(input: PolicyInput, code: string): void {
    try {
      validatePolicyInput(input, isValid);
    } catch (error) {
      expect(error).toBeInstanceOf(DomainError);
      expect((error as DomainError).code).toBe(code);
      return;
    }
    throw new Error(`Expected DomainError ${code}`);
  }

  it("trims and deduplicates allowed recipients", () => {
    const result = validatePolicyInput(
      validInput({ allowedRecipients: [" GAAAA1 ", "GAAAA1", "GBBBB2"] }),
      isValid,
    );
    expect(result.allowedRecipients).toEqual(["GAAAA1", "GBBBB2"]);
  });

  it("rejects invalid limits", () => {
    expectPolicyError(validInput({ perTxLimit: 0n }), "POLICY_PER_TX");
    expectPolicyError(validInput({ dailyLimit: 0n }), "POLICY_DAILY");
    expectPolicyError(validInput({ dailyLimit: 50n * TOKEN, perTxLimit: 100n * TOKEN }), "POLICY_DAILY");
    expectPolicyError(validInput({ approvalThreshold: -1n }), "POLICY_THRESHOLD");
  });

  it("rejects invalid UTC hour windows", () => {
    expectPolicyError(validInput({ startHour: 24 }), "POLICY_HOURS");
    expectPolicyError(validInput({ endHour: 0 }), "POLICY_HOURS");
    expectPolicyError(validInput({ endHour: 25 }), "POLICY_HOURS");
    expectPolicyError(validInput({ startHour: 9, endHour: 9 }), "POLICY_HOURS");
    expectPolicyError(validInput({ startHour: 1.5 }), "POLICY_HOURS");
  });

  it("accepts an overnight window and zero approval threshold", () => {
    const result = validatePolicyInput(
      validInput({ startHour: 22, endHour: 6, approvalThreshold: 0n }),
      isValid,
    );
    expect(result.startHour).toBe(22);
    expect(result.endHour).toBe(6);
    expect(result.approvalThreshold).toBe(0n);
  });

  it("rejects invalid and too many recipients", () => {
    expectPolicyError(validInput({ allowedRecipients: ["not-an-address"] }), "POLICY_RECIPIENTS");
    const tooMany = Array.from({ length: 51 }, (_, index) => `GADDR${index.toString().padStart(4, "0")}`);
    expectPolicyError(validInput({ allowedRecipients: tooMany }), "POLICY_RECIPIENTS");
  });
});
