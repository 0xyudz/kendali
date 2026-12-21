import { describe, expect, it } from "vitest";
import { DomainError } from "@/domain/errors";
import {
  bpsToPercent,
  formatBalance,
  formatStroops,
  formatStroopsExact,
  parsePercentToBps,
  parsePositiveStroops,
  parseStroops,
} from "@/domain/money";

function expectDomainError(fn: () => unknown, code: string): void {
  try {
    fn();
  } catch (error) {
    expect(error).toBeInstanceOf(DomainError);
    expect((error as DomainError).code).toBe(code);
    return;
  }
  throw new Error(`Expected DomainError ${code}`);
}

describe("parseStroops", () => {
  it("parses whole and fractional token amounts into stroops", () => {
    expect(parseStroops("1")).toBe(10_000_000n);
    expect(parseStroops("0.0000001")).toBe(1n);
    expect(parseStroops("12.3456789")).toBe(123_456_789n);
    expect(parseStroops("1.2")).toBe(12_000_000n);
    expect(parseStroops("  100.50  ")).toBe(1_005_000_000n);
  });

  it("rejects malformed and over-precise amounts", () => {
    for (const bad of ["", "abc", "-1", "1.12345678", "1e5", ".5", "1.", "1,000", "1.2.3"]) {
      expectDomainError(() => parseStroops(bad), "INVALID_AMOUNT");
    }
  });
});

describe("parsePositiveStroops", () => {
  it("accepts positive amounts and rejects zero", () => {
    expect(parsePositiveStroops("0.0000001")).toBe(1n);
    expectDomainError(() => parsePositiveStroops("0"), "INVALID_AMOUNT");
    expectDomainError(() => parsePositiveStroops("0.0000000"), "INVALID_AMOUNT");
  });
});

describe("formatting", () => {
  it("formats stroops with configurable precision", () => {
    expect(formatStroops(123_456_789n)).toBe("12.35");
    expect(formatStroops(123_456_789n, { minimumFractionDigits: 0, maximumFractionDigits: 7 })).toBe("12.3456789");
    expect(formatStroops(1_234_567_890_000n)).toBe("123,456.79");
    expect(formatStroops(0n)).toBe("0.00");
  });

  it("formats exact amounts without trailing zeros", () => {
    expect(formatStroopsExact(12_000_000n)).toBe("1.2");
    expect(formatStroopsExact(0n)).toBe("0");
    expect(formatStroopsExact(1n)).toBe("0.0000001");
    expect(formatStroopsExact(-15_000_000n)).toBe("-1.5");
  });

  it("keeps tiny non-zero balances visible", () => {
    expect(formatBalance(0n)).toBe("0.00");
    expect(formatBalance(5n)).toBe("0.0000005");
    expect(formatBalance(10_000_000n)).toBe("1.00");
  });
});

describe("percent / basis points", () => {
  it("converts percent strings to basis points", () => {
    expect(parsePercentToBps("50")).toBe(5000);
    expect(parsePercentToBps("12.5")).toBe(1250);
    expect(parsePercentToBps("12.34")).toBe(1234);
    expect(parsePercentToBps("100%")).toBe(10_000);
    expect(parsePercentToBps("0")).toBe(0);
  });

  it("rejects invalid percentages", () => {
    for (const bad of ["", "33.333", "101", "-1", "abc", "1.2.3"]) {
      expectDomainError(() => parsePercentToBps(bad), "INVALID_PERCENT");
    }
  });

  it("converts basis points back to percent strings", () => {
    expect(bpsToPercent(10_000)).toBe("100");
    expect(bpsToPercent(5000)).toBe("50");
    expect(bpsToPercent(1250)).toBe("12.5");
    expect(bpsToPercent(1234)).toBe("12.34");
    expect(bpsToPercent(1)).toBe("0.01");
  });
});
