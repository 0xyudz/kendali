import { DomainError } from "./errors";

/**
 * Stellar assets (including USDC) use seven decimal places on the ledger.
 * All financial arithmetic in Kendali is performed on integer base units.
 */
export const STELLAR_DECIMALS = 7;
export const BASE_UNITS_PER_UNIT = 10_000_000n;

const AMOUNT_PATTERN = /^\d+(\.\d{1,7})?$/;

export function parseStroops(input: string): bigint {
  const value = input.trim();
  if (!AMOUNT_PATTERN.test(value)) {
    throw new DomainError(
      "INVALID_AMOUNT",
      "Enter a positive amount with at most 7 decimal places.",
    );
  }

  const [whole, fraction = ""] = value.split(".");
  const padded = fraction.padEnd(STELLAR_DECIMALS, "0");
  return BigInt(whole) * BASE_UNITS_PER_UNIT + BigInt(padded || "0");
}

export function parsePositiveStroops(input: string): bigint {
  const amount = parseStroops(input);
  if (amount <= 0n) {
    throw new DomainError("INVALID_AMOUNT", "Amount must be greater than zero.");
  }
  return amount;
}

export function formatStroopsExact(stroops: bigint): string {
  const negative = stroops < 0n;
  const absolute = negative ? -stroops : stroops;
  const whole = absolute / BASE_UNITS_PER_UNIT;
  const fraction = (absolute % BASE_UNITS_PER_UNIT)
    .toString()
    .padStart(STELLAR_DECIMALS, "0")
    .replace(/0+$/, "");

  const base = fraction.length > 0 ? `${whole}.${fraction}` : `${whole}`;
  return negative ? `-${base}` : base;
}

export function formatStroops(
  stroops: bigint,
  options: { minimumFractionDigits?: number; maximumFractionDigits?: number } = {},
): string {
  const { minimumFractionDigits = 2, maximumFractionDigits = 2 } = options;
  const min = Math.max(0, Math.min(STELLAR_DECIMALS, Math.trunc(minimumFractionDigits)));
  const max = Math.max(min, Math.min(STELLAR_DECIMALS, Math.trunc(maximumFractionDigits)));
  const negative = stroops < 0n;
  const absolute = negative ? -stroops : stroops;
  // Round half-up at the displayed precision before formatting.
  const drop = STELLAR_DECIMALS - max;
  const rounded =
    drop > 0 ? (absolute + 5n * 10n ** BigInt(drop - 1)) / 10n ** BigInt(drop) : absolute;
  const scale = 10n ** BigInt(max);
  const whole = rounded / scale;
  const fraction =
    max > 0
      ? (rounded % scale).toString().padStart(max, "0").replace(/0+$/, "").padEnd(min, "0")
      : "";
  const grouped = whole.toString().replace(/\B(?=(\d{3})+(?!\d))/g, ",");
  const base = fraction.length > 0 ? `${grouped}.${fraction}` : grouped;
  return negative && rounded !== 0n ? `-${base}` : base;
}

/**
 * Balances use two decimals normally, but very small amounts remain visible
 * instead of being displayed as zero.
 */
export function formatBalance(stroops: bigint): string {
  if (stroops === 0n) {
    return "0.00";
  }
  if (stroops > 0n && stroops < BASE_UNITS_PER_UNIT / 100n) {
    return formatStroopsExact(stroops);
  }
  return formatStroops(stroops);
}

export function parsePercentToBps(input: string): number {
  const value = input.trim().replace(/%$/, "");
  if (!/^\d+(\.\d{1,2})?$/.test(value)) {
    throw new DomainError(
      "INVALID_PERCENT",
      "Percentages may have at most two decimal places.",
    );
  }
  const [whole, fraction = ""] = value.split(".");
  const bps = Number(whole) * 100 + Number(fraction.padEnd(2, "0"));
  if (bps < 0 || bps > 10_000) {
    throw new DomainError(
      "INVALID_PERCENT",
      "Percentages must be between 0% and 100%.",
    );
  }
  return bps;
}

export function bpsToPercent(bps: number): string {
  const whole = Math.floor(bps / 100);
  const fraction = (bps % 100).toString().padStart(2, "0").replace(/0+$/, "");
  return fraction.length > 0 ? `${whole}.${fraction}` : `${whole}`;
}

export function toBigInt(value: bigint | number | string): bigint {
  if (typeof value === "bigint") {
    return value;
  }
  if (typeof value === "number") {
    if (!Number.isSafeInteger(value)) {
      throw new DomainError("INVALID_INTEGER", "Value is outside the safe range.");
    }
    return BigInt(value);
  }
  if (!/^-?\d+$/.test(value)) {
    throw new DomainError("INVALID_INTEGER", "Value must be an integer.");
  }
  return BigInt(value);
}
