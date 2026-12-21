import { StrKey } from "@stellar/stellar-sdk";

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
