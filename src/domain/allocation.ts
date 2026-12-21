import { DomainError } from "./errors";

export interface AllocationRule {
  label: string;
  destination: string;
  bps: number;
}

export const MAX_ALLOCATION_RULES = 20;
export const BPS_DENOMINATOR = 10_000;

export interface AllocationShare {
  rule: AllocationRule;
  amount: bigint;
}

export function validateAllocationRules(
  rules: AllocationRule[],
  isValidDestination: (address: string) => boolean,
): AllocationRule[] {
  if (rules.length === 0) {
    throw new DomainError(
      "ALLOCATION_EMPTY",
      "Add at least one allocation destination.",
    );
  }
  if (rules.length > MAX_ALLOCATION_RULES) {
    throw new DomainError(
      "ALLOCATION_TOO_MANY",
      `Allocations may contain at most ${MAX_ALLOCATION_RULES} destinations.`,
    );
  }

  const seenDestinations = new Set<string>();
  const labelEncoder = new TextEncoder();
  const normalized = rules.map((rule) => {
    const label = rule.label.trim();
    const labelBytes = labelEncoder.encode(label).length;
    if (labelBytes === 0 || labelBytes > 40) {
      throw new DomainError(
        "ALLOCATION_LABEL",
        "Each allocation needs a label of 1–40 bytes.",
      );
    }
    const destination = rule.destination.trim();
    if (!isValidDestination(destination)) {
      throw new DomainError(
        "ALLOCATION_DESTINATION",
        `"${label}" has an invalid Stellar address.`,
      );
    }
    if (seenDestinations.has(destination)) {
      throw new DomainError(
        "ALLOCATION_DUPLICATE",
        "Allocation destinations must be unique.",
      );
    }
    seenDestinations.add(destination);

    if (!Number.isInteger(rule.bps) || rule.bps <= 0 || rule.bps > BPS_DENOMINATOR) {
      throw new DomainError(
        "ALLOCATION_BPS",
        "Each allocation percentage must be greater than 0% and at most 100%.",
      );
    }
    return { label, destination, bps: rule.bps };
  });

  const total = normalized.reduce((sum, rule) => sum + rule.bps, 0);
  if (total !== BPS_DENOMINATOR) {
    throw new DomainError(
      "ALLOCATION_TOTAL",
      "Allocation percentages must total exactly 100%.",
    );
  }

  return normalized;
}

/**
 * Splits an amount at base-unit precision. Whole-unit division is floored and
 * the remaining base units go to the rules with the largest remainders, which
 * guarantees the distributed sum is exactly the input amount.
 */
export function computeAllocation(
  totalAmount: bigint,
  rules: AllocationRule[],
): AllocationShare[] {
  if (totalAmount <= 0n) {
    throw new DomainError(
      "INVALID_AMOUNT",
      "Allocation amount must be greater than zero.",
    );
  }
  if (rules.length === 0) {
    throw new DomainError(
      "ALLOCATION_EMPTY",
      "Add at least one allocation destination.",
    );
  }

  const totalBps = rules.reduce((sum, rule) => sum + rule.bps, 0);
  if (totalBps !== BPS_DENOMINATOR) {
    throw new DomainError(
      "ALLOCATION_TOTAL",
      "Allocation percentages must total exactly 100%.",
    );
  }

  const denominator = BigInt(BPS_DENOMINATOR);
  const shares = rules.map((rule) => {
    const exact = totalAmount * BigInt(rule.bps);
    return {
      rule,
      amount: exact / denominator,
      remainder: exact % denominator,
    };
  });

  let assigned = shares.reduce((sum, share) => sum + share.amount, 0n);
  let unassigned = totalAmount - assigned;

  const byRemainder = [...shares].sort((a, b) => {
    if (a.remainder === b.remainder) {
      return rules.indexOf(a.rule) - rules.indexOf(b.rule);
    }
    return a.remainder > b.remainder ? -1 : 1;
  });

  let cursor = 0;
  while (unassigned > 0n) {
    const share = byRemainder[cursor % byRemainder.length];
    share.amount += 1n;
    unassigned -= 1n;
    cursor += 1;
  }

  assigned = shares.reduce((sum, share) => sum + share.amount, 0n);
  if (assigned !== totalAmount) {
    throw new DomainError(
      "ALLOCATION_MISMATCH",
      "Allocation split did not reconcile with the total amount.",
    );
  }

  return shares.map(({ rule, amount }) => ({ rule, amount }));
}
