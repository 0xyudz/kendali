import { Address, nativeToScVal, scValToNative, xdr } from "@stellar/stellar-sdk";
import { AppError } from "../http";

export function scAddress(address: string): xdr.ScVal {
  return new Address(address).toScVal();
}

export function scI128(value: bigint): xdr.ScVal {
  return nativeToScVal(value, { type: "i128" });
}

export function scU32(value: number): xdr.ScVal {
  return nativeToScVal(value, { type: "u32" });
}

export function scBool(value: boolean): xdr.ScVal {
  return nativeToScVal(value, { type: "bool" });
}

export function scString(value: string): xdr.ScVal {
  return nativeToScVal(value, { type: "string" });
}

export function scBytes(value: Buffer): xdr.ScVal {
  return xdr.ScVal.scvBytes(value);
}

export function scBytesHex(hex: string): xdr.ScVal {
  return xdr.ScVal.scvBytes(Buffer.from(hex, "hex"));
}

export function scAddressVec(addresses: string[]): xdr.ScVal {
  return xdr.ScVal.scvVec(addresses.map((address) => scAddress(address)));
}

export interface AllocationRuleValue {
  label: string;
  destination: string;
  bps: number;
}

/**
 * Soroban encodes #[contracttype] structs as ScMap entries sorted by field
 * name. The Rust struct fields are `label`, `destination`, `bps`, so the
 * sorted symbol order is bps, destination, label.
 */
export function scAllocationRule(rule: AllocationRuleValue): xdr.ScVal {
  return xdr.ScVal.scvMap([
    new xdr.ScMapEntry({ key: xdr.ScVal.scvSymbol("bps"), val: scU32(rule.bps) }),
    new xdr.ScMapEntry({ key: xdr.ScVal.scvSymbol("destination"), val: scAddress(rule.destination) }),
    new xdr.ScMapEntry({ key: xdr.ScVal.scvSymbol("label"), val: scString(rule.label) }),
  ]);
}

export function scAllocationRules(rules: AllocationRuleValue[]): xdr.ScVal {
  return xdr.ScVal.scvVec(rules.map(scAllocationRule));
}

export function decodeScVal<T = unknown>(value: xdr.ScVal): T {
  return scValToNative(value) as T;
}

export function asRecord(value: unknown, label: string): Record<string, unknown> {
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    throw new AppError(502, "UNEXPECTED_CHAIN_RESPONSE", `Unexpected ${label} returned by the contract.`);
  }
  return value as Record<string, unknown>;
}

export function asBigInt(value: unknown, label: string): bigint {
  if (typeof value === "bigint") return value;
  if (typeof value === "number" && Number.isSafeInteger(value)) return BigInt(value);
  if (typeof value === "string" && /^-?\d+$/.test(value)) return BigInt(value);
  throw new AppError(502, "UNEXPECTED_CHAIN_RESPONSE", `Unexpected ${label} returned by the contract.`);
}

export function asNumber(value: unknown, label: string): number {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value === "bigint" && value >= BigInt(Number.MIN_SAFE_INTEGER) && value <= BigInt(Number.MAX_SAFE_INTEGER)) {
    return Number(value);
  }
  throw new AppError(502, "UNEXPECTED_CHAIN_RESPONSE", `Unexpected ${label} returned by the contract.`);
}

export function asBoolean(value: unknown, label: string): boolean {
  if (typeof value === "boolean") return value;
  throw new AppError(502, "UNEXPECTED_CHAIN_RESPONSE", `Unexpected ${label} returned by the contract.`);
}

export function asString(value: unknown, label: string): string {
  if (typeof value === "string") return value;
  throw new AppError(502, "UNEXPECTED_CHAIN_RESPONSE", `Unexpected ${label} returned by the contract.`);
}
