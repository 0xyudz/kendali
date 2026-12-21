import { randomBytes } from "node:crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { AppError } from "@/server/http";
import { bootTestEnv, type TestEnv } from "./helpers/harness";
import { TEST_CONTRACT_ID, TEST_OWNER, seedPayment, seedTreasury } from "./helpers/test-db";

const mocks = vi.hoisted(() => ({
  getLedgerEntries: vi.fn(),
  getTransaction: vi.fn(),
  prepareContractCall: vi.fn(),
  prepareRestoreForCall: vi.fn(),
  getRpcAccount: vi.fn(),
  readPolicyState: vi.fn(),
  readAgentState: vi.fn(),
  readTreasuryChainState: vi.fn(),
  readAllocationRules: vi.fn(),
  getTreasuryFromFactory: vi.fn(),
  getTreasuryForOwner: vi.fn(),
}));

vi.mock("@/server/stellar/client", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/server/stellar/client")>();
  return {
    ...actual,
    getRpcServer: () => ({
      getLedgerEntries: mocks.getLedgerEntries,
      getTransaction: mocks.getTransaction,
    }),
    getRpcAccount: mocks.getRpcAccount,
    prepareContractCall: mocks.prepareContractCall,
    prepareRestoreForCall: mocks.prepareRestoreForCall,
  };
});

vi.mock("@/server/stellar/reads", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/server/stellar/reads")>();
  return {
    ...actual,
    readPolicyState: mocks.readPolicyState,
    readAgentState: mocks.readAgentState,
    readTreasuryChainState: mocks.readTreasuryChainState,
    readAllocationRules: mocks.readAllocationRules,
    getTreasuryFromFactory: mocks.getTreasuryFromFactory,
    getTreasuryForOwner: mocks.getTreasuryForOwner,
  };
});

let env: TestEnv;
let ttl: typeof import("@/server/stellar/ttl");

function preparedCall() {
  return {
    xdr: "AAAA-renew-xdr",
    hash: randomBytes(32).toString("hex"),
    expiresAt: new Date(Date.now() + 300_000),
    fee: "100",
  };
}

beforeAll(async () => {
  env = await bootTestEnv("ttl");
  ttl = await import("@/server/stellar/ttl");
}, 60_000);

beforeEach(async () => {
  vi.clearAllMocks();
  await env.resetData();
  mocks.getTransaction.mockResolvedValue({ status: "NOT_FOUND" });
});

afterAll(async () => {
  await env.db.cleanup();
});

describe("readContractTtl", () => {
  it("reports the remaining lifetime from the live-until ledger", async () => {
    mocks.getLedgerEntries.mockResolvedValue({
      latestLedger: 6_366_305,
      entries: [{ liveUntilLedgerSeq: 6_483_314, lastModifiedLedgerSeq: 6_300_000 }],
    });

    const state = await ttl.readContractTtl(TEST_CONTRACT_ID);
    expect(state.archived).toBe(false);
    expect(state.latestLedger).toBe(6_366_305);
    expect(state.liveUntilLedgerSeq).toBe(6_483_314);
    expect(state.remainingLedgers).toBe(117_009);
    expect(state.remainingDays).toBe(7);
    expect(state.needsRenewal).toBe(false);
  });

  it("flags renewal when the remaining TTL drops below twice the contract threshold", async () => {
    mocks.getLedgerEntries.mockResolvedValue({
      latestLedger: 1_000_000,
      entries: [{ liveUntilLedgerSeq: 1_020_000 }],
    });

    const state = await ttl.readContractTtl(TEST_CONTRACT_ID);
    expect(state.remainingLedgers).toBe(20_000);
    expect(state.remainingLedgers).toBeLessThanOrEqual(ttl.RENEW_WHEN_REMAINING_LEDGERS);
    expect(state.needsRenewal).toBe(true);
    expect(state.archived).toBe(false);
  });

  it("reports archived when the network returns no ledger entry", async () => {
    mocks.getLedgerEntries.mockResolvedValue({ latestLedger: 9_000_000, entries: [] });

    const state = await ttl.readContractTtl(TEST_CONTRACT_ID);
    expect(state.archived).toBe(true);
    expect(state.liveUntilLedgerSeq).toBeNull();
    expect(state.remainingLedgers).toBeNull();
    expect(state.needsRenewal).toBe(true);
  });

  it("throws RPC_UNAVAILABLE when the ledger lookup fails", async () => {
    mocks.getLedgerEntries.mockRejectedValue(new Error("socket hang up"));

    await expect(ttl.readContractTtl(TEST_CONTRACT_ID)).rejects.toSatisfy((error: unknown) => {
      expect(error).toBeInstanceOf(AppError);
      expect((error as AppError).code).toBe("RPC_UNAVAILABLE");
      return true;
    });
  });
});

describe("prepareRenewTreasuryState", () => {
  it("calls the renew_executed_refs keeper with the executed references", async () => {
    mocks.prepareContractCall.mockResolvedValue(preparedCall());

    const result = await ttl.prepareRenewTreasuryState({
      ownerAddress: TEST_OWNER,
      contractId: TEST_CONTRACT_ID,
      executedRefs: ["aa".repeat(32), "bb".repeat(32)],
    });

    expect(result.kind).toBe("EXTEND_TTL");
    expect(result.method).toBe("renew_executed_refs");
    expect(result.restored).toBe(false);
    const call = mocks.prepareContractCall.mock.calls[0][0];
    expect(call.method).toBe("renew_executed_refs");
    // One Vec<Bytes> argument holding both references.
    expect(call.args).toHaveLength(1);
    expect(call.args[0].vec).toHaveLength(2);
  });

  it("falls back to a restore transaction when the contract state is archived", async () => {
    mocks.prepareContractCall.mockRejectedValue(
      new AppError(409, "CONTRACT_STATE_ARCHIVED", "archived"),
    );
    mocks.prepareRestoreForCall.mockResolvedValue(preparedCall());

    const result = await ttl.prepareRenewTreasuryState({
      ownerAddress: TEST_OWNER,
      contractId: TEST_CONTRACT_ID,
      executedRefs: [],
    });

    expect(result.kind).toBe("RESTORE_STATE");
    expect(result.method).toBe("restoreFootprint");
    expect(result.restored).toBe(true);
    expect(mocks.prepareRestoreForCall).toHaveBeenCalledWith(
      expect.objectContaining({ method: "extend_instance_ttl", args: [] }),
    );
  });

  it("rethrows a non-archived failure instead of restoring blindly", async () => {
    mocks.prepareContractCall.mockRejectedValue(
      new AppError(503, "RPC_UNAVAILABLE", "down"),
    );

    await expect(
      ttl.prepareRenewTreasuryState({
        ownerAddress: TEST_OWNER,
        contractId: TEST_CONTRACT_ID,
        executedRefs: [],
      }),
    ).rejects.toSatisfy((error: unknown) => {
      expect((error as AppError).code).toBe("RPC_UNAVAILABLE");
      return true;
    });
    expect(mocks.prepareRestoreForCall).not.toHaveBeenCalled();
  });

  it("reports the archive error when the restore transaction cannot be built", async () => {
    mocks.prepareContractCall.mockRejectedValue(
      new AppError(409, "CONTRACT_STATE_ARCHIVED", "archived"),
    );
    mocks.prepareRestoreForCall.mockResolvedValue(null);

    await expect(
      ttl.prepareRenewTreasuryState({
        ownerAddress: TEST_OWNER,
        contractId: TEST_CONTRACT_ID,
        executedRefs: [],
      }),
    ).rejects.toSatisfy((error: unknown) => {
      expect((error as AppError).code).toBe("CONTRACT_STATE_ARCHIVED");
      return true;
    });
  });
});

describe("treasury service renewal", () => {
  it("persists a RENEW_TTL action listing the executed references", async () => {
    const treasury = await seedTreasury();
    const confirmed = await seedPayment({ treasuryId: treasury.id, status: "CONFIRMED" });
    mocks.prepareContractCall.mockResolvedValue(preparedCall());

    const action = await env.treasury.prepareRenewTreasuryState(TEST_OWNER);
    expect(action.kind).toBe("RENEW_TTL");

    const row = await env.prisma.preparedAction.findUniqueOrThrow({
      where: { id: action.actionId },
    });
    const payload = JSON.parse(row.payload) as {
      method: string;
      restored: boolean;
      referenceCount: number;
    };
    expect(payload).toEqual({ method: "renew_executed_refs", restored: false, referenceCount: 1 });

    const call = mocks.prepareContractCall.mock.calls[0][0];
    const refs = (call.args[0].vec as { bytes: { value: Buffer } }[]).map((item) =>
      Buffer.from(item.bytes.value).toString("hex"),
    );
    expect(refs).toEqual([confirmed.onchainRef]);
  });

  it("includes the contract TTL on the treasury page and tolerates a read failure", async () => {
    const treasury = await seedTreasury();
    mocks.readTreasuryChainState.mockResolvedValue({
      balanceStroops: "0",
      policy: {
        perTxLimitStroops: "1000000000",
        dailyLimitStroops: "5000000000",
        approvalThresholdStroops: "2500000000",
        startHour: 0,
        endHour: 24,
        allowedRecipients: [],
        active: true,
        paused: false,
        dailySpentStroops: "0",
      },
      allocationRules: [],
      fetchedAt: new Date().toISOString(),
    });
    mocks.getLedgerEntries.mockResolvedValue({
      latestLedger: 100,
      entries: [{ liveUntilLedgerSeq: 500_000 }],
    });

    const ok = await env.treasury.getTreasuryPageData(TEST_OWNER);
    expect(ok.ttl?.liveUntilLedgerSeq).toBe(500_000);
    expect(ok.ttlError).toBeNull();

    mocks.getLedgerEntries.mockRejectedValue(new Error("boom"));
    const degraded = await env.treasury.getTreasuryPageData(TEST_OWNER);
    expect(degraded.ttl).toBeNull();
    expect(degraded.ttlError).toBeTruthy();
    // The rest of the page still loads.
    expect(degraded.treasury?.contractId).toBe(treasury.contractId);
  });
});

