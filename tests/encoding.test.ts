import { Keypair, scValToNative } from "@stellar/stellar-sdk";
import { describe, expect, it } from "vitest";
import {
  scAddress,
  scAddressVec,
  scAllocationRules,
  scBool,
  scBytesHex,
  scI128,
  scString,
  scU32,
} from "@/server/stellar/encoding";

const addressA = Keypair.fromRawEd25519Seed(Buffer.alloc(32, 1)).publicKey();
const addressB = Keypair.fromRawEd25519Seed(Buffer.alloc(32, 2)).publicKey();

describe("Soroban ScVal encoding", () => {
  it("encodes allocation rule structs as sorted ScMaps", () => {
    const value = scAllocationRules([
      { label: "Ops", destination: addressA, bps: 7000 },
      { label: "Reserve", destination: addressB, bps: 3000 },
    ]);
    const native = scValToNative(value) as Array<Record<string, unknown>>;
    expect(native).toHaveLength(2);
    expect(Object.keys(native[0])).toEqual(["bps", "destination", "label"]);
    expect(native[0].bps).toBe(7000);
    expect(native[0].label).toBe("Ops");
    expect(String(native[0].destination)).toBe(addressA);
    expect(native[1].bps).toBe(3000);
    expect(String(native[1].destination)).toBe(addressB);
  });

  it("round-trips scalar values", () => {
    expect(scValToNative(scI128(123_456_789n))).toBe(123_456_789n);
    expect(scValToNative(scU32(24))).toBe(24);
    expect(scValToNative(scBool(true))).toBe(true);
    expect(scValToNative(scString("hello"))).toBe("hello");
    expect(String(scValToNative(scAddress(addressA)))).toBe(addressA);
    expect(scValToNative(scAddressVec([addressA, addressB]))).toEqual([addressA, addressB]);
  });

  it("encodes hex references as bytes", () => {
    const bytes = scValToNative(scBytesHex("00ff10")) as Buffer;
    expect(Buffer.from(bytes)).toEqual(Buffer.from([0x00, 0xff, 0x10]));
  });
});
