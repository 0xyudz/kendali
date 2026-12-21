import { StrKey } from "@stellar/stellar-sdk";
import { DomainError } from "./errors";

export function isValidAccountAddress(address: string): boolean {
  try {
    return StrKey.isValidEd25519PublicKey(address);
  } catch {
    return false;
  }
}

export function isValidContractAddress(address: string): boolean {
  try {
    return StrKey.isValidContract(address);
  } catch {
    return false;
  }
}

export function isValidStellarAddress(address: string): boolean {
  return isValidAccountAddress(address) || isValidContractAddress(address);
}

export function assertAccountAddress(
  address: string,
  label = "Stellar address",
): string {
  const normalized = address.trim();
  if (!isValidAccountAddress(normalized)) {
    throw new DomainError(
      "INVALID_ADDRESS",
      `${label} is not a valid Stellar account address.`,
    );
  }
  return normalized;
}

export function assertStellarAddress(
  address: string,
  label = "Stellar address",
): string {
  const normalized = address.trim();
  if (!isValidStellarAddress(normalized)) {
    throw new DomainError(
      "INVALID_ADDRESS",
      `${label} is not a valid Stellar address.`,
    );
  }
  return normalized;
}
