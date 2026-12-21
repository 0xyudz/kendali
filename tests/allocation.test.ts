import { describe, expect, it } from "vitest";
import {
  computeAllocation,
  validateAllocationRules,
  type AllocationRule,
} from "@/domain/allocation";
import { DomainError } from "@/domain/errors";

const isValidDestination = (address: string) => /^G[A-Z0-9]{4,}$/.test(address);

function rules(...items: Array<[string, string, number]>): AllocationRule[] {
  return items.map(([label, destination, bps]) => ({ label, destination, bps }));
}

function expectAllocationError(fn: () => unknown, code: string): void {
  try {
    fn();
  } catch (error) {
    expect(error).toBeInstanceOf(DomainError);
    expect((error as DomainError).code).toBe(code);
    return;
  }
  throw new Error(`Expected DomainError ${code}`);
}

describe("validateAllocationRules", () => {
  it("normalizes labels and destinations and accepts a 100% split", () => {
    const result = validateAllocationRules(
      rules([" Ops ", " GAAAA1 ", 7000], ["Reserve", "GBBBB2", 3000]),
      isValidDestination,
    );
    expect(result).toEqual([
      { label: "Ops", destination: "GAAAA1", bps: 7000 },
      { label: "Reserve", destination: "GBBBB2", bps: 3000 },
    ]);
  });

  it("rejects empty rule sets and too many rules", () => {
    expectAllocationError(() => validateAllocationRules([], isValidDestination), "ALLOCATION_EMPTY");
    const many = Array.from({ length: 21 }, (_, index) =>
      rules([`R${index}`, `GDEST${index}`, 0])[0],
    );
    expectAllocationError(
      () => validateAllocationRules(many, isValidDestination),
      "ALLOCATION_TOO_MANY",
    );
  });

  it("rejects invalid labels including multi-byte labels over 40 bytes", () => {
    expectAllocationError(
      () => validateAllocationRules(rules(["   ", "GAAAA1", 10_000]), isValidDestination),
      "ALLOCATION_LABEL",
    );
    expectAllocationError(
      () => validateAllocationRules(rules(["é".repeat(21), "GAAAA1", 10_000]), isValidDestination),
      "ALLOCATION_LABEL",
    );
    const fortyBytes = "é".repeat(20);
    expect(
      validateAllocationRules(rules([fortyBytes, "GAAAA1", 10_000]), isValidDestination)[0].label,
    ).toBe(fortyBytes);
  });

  it("rejects invalid and duplicate destinations", () => {
    expectAllocationError(
      () => validateAllocationRules(rules(["Ops", "bad", 10_000]), isValidDestination),
      "ALLOCATION_DESTINATION",
    );
    expectAllocationError(
      () =>
        validateAllocationRules(
          rules(["Ops", "GAAAA1", 5000], ["Reserve", "GAAAA1", 5000]),
          isValidDestination,
        ),
      "ALLOCATION_DUPLICATE",
    );
  });

  it("rejects invalid basis points and totals other than 100%", () => {
    expectAllocationError(
      () => validateAllocationRules(rules(["Ops", "GAAAA1", 0]), isValidDestination),
      "ALLOCATION_BPS",
    );
    expectAllocationError(
      () => validateAllocationRules(rules(["Ops", "GAAAA1", -100]), isValidDestination),
      "ALLOCATION_BPS",
    );
    expectAllocationError(
      () => validateAllocationRules(rules(["Ops", "GAAAA1", 10_001]), isValidDestination),
      "ALLOCATION_BPS",
    );
    expectAllocationError(
      () => validateAllocationRules(rules(["Ops", "GAAAA1", 5000.5]), isValidDestination),
      "ALLOCATION_BPS",
    );
    expectAllocationError(
      () => validateAllocationRules(rules(["Ops", "GAAAA1", 6000], ["Reserve", "GBBBB2", 3000]), isValidDestination),
      "ALLOCATION_TOTAL",
    );
  });
});

describe("computeAllocation", () => {
  it("splits whole amounts exactly according to basis points", () => {
    const shares = computeAllocation(
      1000n * 10_000_000n,
      rules(["Ops", "GAAAA1", 7000], ["Reserve", "GBBBB2", 3000]),
    );
    expect(shares.map((share) => share.amount)).toEqual([700n * 10_000_000n, 300n * 10_000_000n]);
  });

  it("gives remainder base units to the largest remainders", () => {
    const shares = computeAllocation(
      100n,
      rules(["A", "GAAAA1", 3333], ["B", "GBBBB2", 3333], ["C", "GCCCC3", 3334]),
    );
    expect(shares.map((share) => share.amount)).toEqual([33n, 33n, 34n]);
    expect(shares.reduce((sum, share) => sum + share.amount, 0n)).toBe(100n);
  });

  it("breaks remainder ties in rule order", () => {
    const twoWay = rules(["A", "GAAAA1", 5000], ["B", "GBBBB2", 5000]);
    expect(computeAllocation(1n, twoWay).map((share) => share.amount)).toEqual([1n, 0n]);
    expect(computeAllocation(3n, twoWay).map((share) => share.amount)).toEqual([2n, 1n]);
  });

  it("always distributes the exact total for awkward amounts", () => {
    const threeWay = rules(
      ["Ops", "GAAAA1", 7000],
      ["Reserve", "GBBBB2", 2000],
      ["Team", "GCCCC3", 1000],
    );
    for (const total of [1n, 7n, 99n, 101n, 999n, 123_456_789n, 10_000_000_003n]) {
      const shares = computeAllocation(total, threeWay);
      const sum = shares.reduce((acc, share) => acc + share.amount, 0n);
      expect(sum).toBe(total);
      for (const share of shares) {
        const exactFloor = (total * BigInt(share.rule.bps)) / 10_000n;
        expect(share.amount === exactFloor || share.amount === exactFloor + 1n).toBe(true);
      }
    }
  });

  it("rejects invalid totals and rule sets", () => {
    expectAllocationError(() => computeAllocation(0n, rules(["A", "GAAAA1", 10_000])), "INVALID_AMOUNT");
    expectAllocationError(() => computeAllocation(100n, []), "ALLOCATION_EMPTY");
    expectAllocationError(
      () => computeAllocation(100n, rules(["A", "GAAAA1", 9000], ["B", "GBBBB2", 500])),
      "ALLOCATION_TOTAL",
    );
  });
});
