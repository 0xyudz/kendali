import { describe, expect, it } from "vitest";
import { AppError } from "@/server/http";
import { contractErrorCode, mapSimulationError } from "@/server/stellar/errors";

function codeOf(error: unknown): string {
  expect(error).toBeInstanceOf(AppError);
  return (error as AppError).code;
}

describe("mapSimulationError", () => {
  it("decodes a known treasury contract error code", () => {
    const error = mapSimulationError("HostError: Error(Contract, #4)", "treasury");
    expect(codeOf(error)).toBe("CONTRACT_REJECTED");
    expect((error as AppError).message).toContain("paused");
  });

  it("decodes the factory duplicate-treasury error", () => {
    const error = mapSimulationError("HostError: Error(Contract, #3)", "factory");
    expect(codeOf(error)).toBe("CONTRACT_REJECTED");
    expect((error as AppError).message).toContain("already exists");
  });

  it("reports a missing contract entrypoint as an explicit compatibility error", () => {
    // This is what the Soroban host returns when the deployed Wasm does not
    // export the invoked function (e.g. a treasury created before the TTL
    // keeper entrypoints existed).
    const error = mapSimulationError(
      "HostError: Error(WasmVm, MissingValue)\nDebug info: ...",
      "treasury",
    );
    expect(codeOf(error)).toBe("CONTRACT_ENTRYPOINT_MISSING");
    expect((error as AppError).status).toBe(422);
    expect((error as AppError).message).toContain("older build");
  });

  it("does not confuse a missing storage entry with a missing entrypoint", () => {
    // A contract that does not exist reports a Storage error, not a WasmVm one.
    const error = mapSimulationError("HostError: Error(Storage, MissingValue)", "treasury");
    expect(codeOf(error)).toBe("SIMULATION_FAILED");
  });

  it("still maps trustline and balance failures", () => {
    expect(codeOf(mapSimulationError("HostError: trustline missing", "treasury"))).toBe(
      "ASSET_TRUSTLINE_MISSING",
    );
    expect(codeOf(mapSimulationError("HostError: balance is not sufficient", "treasury"))).toBe(
      "INSUFFICIENT_BALANCE",
    );
    expect(codeOf(mapSimulationError("HostError: account not found", "treasury"))).toBe(
      "ACCOUNT_NOT_FUNDED",
    );
  });

  it("extracts contract error codes from host error text", () => {
    expect(contractErrorCode("HostError: Error(Contract, #16)")).toBe(16);
    expect(contractErrorCode("HostError: Error(WasmVm, MissingValue)")).toBeNull();
  });
});
