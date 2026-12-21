import { randomBytes } from "node:crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { AppError } from "@/server/http";
import { bootTestEnv, type TestEnv } from "./helpers/harness";
import {
  TEST_CONTRACT_ID,
  TEST_OWNER,
  TEST_RECIPIENT,
  TEST_RECIPIENT_2,
  allowedPolicy,
  seedTreasury,
} from "./helpers/test-db";

const mocks = vi.hoisted(() => ({
  getTransaction: vi.fn(),
  prepareContractCall: vi.fn(),
  prepareRestoreForCall: vi.fn(),
  getRpcAccount: vi.fn(),
  readPolicyState: vi.fn(),
  readAgentState: vi.fn(),
  readTreasuryChainState: vi.fn(),
  readAllocationRules: vi.fn(),
  getBalanceOnchain: vi.fn(),
  getAllocationRulesOnchain: vi.fn(),
  getTreasuryFromFactory: vi.fn(),
  getTreasuryForOwner: vi.fn(),
}));

vi.mock("@/server/stellar/client", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/server/stellar/client")>();
  return {
    ...actual,
    getRpcServer: () => ({ getTransaction: mocks.getTransaction }),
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
    getBalanceOnchain: mocks.getBalanceOnchain,
    getAllocationRulesOnchain: mocks.getAllocationRulesOnchain,
    getTreasuryFromFactory: mocks.getTreasuryFromFactory,
    getTreasuryForOwner: mocks.getTreasuryForOwner,
  };
});

let env: TestEnv;

const RULES = [
  { label: "Ops", destination: TEST_RECIPIENT, bps: 6_000 },
  { label: "Reserve", destination: TEST_RECIPIENT_2, bps: 4_000 },
];

function expectAppError(error: unknown, code: string, status: number): void {
  expect(error).toBeInstanceOf(AppError);
  const appError = error as AppError;
  expect(appError.code).toBe(code);
  expect(appError.status).toBe(status);
}

beforeAll(async () => {
  env = await bootTestEnv("allocation");
}, 60_000);

beforeEach(async () => {
  vi.clearAllMocks();
  await env.resetData();
  mocks.getRpcAccount.mockResolvedValue({ accountId: TEST_OWNER, sequenceNumber: () => "1" });
  mocks.getAllocationRulesOnchain.mockResolvedValue(RULES);
  mocks.getBalanceOnchain.mockResolvedValue(10_000_000_000n);
  mocks.prepareContractCall.mockImplementation(async () => ({
    xdr: "AAAA-prepared-xdr",
    hash: randomBytes(32).toString("hex"),
    expiresAt: new Date(Date.now() + 300_000),
    fee: "100",
  }));
  mocks.getTransaction.mockResolvedValue({ status: "NOT_FOUND" });
});

afterAll(async () => {
  await env.db.cleanup();
});

describe("allocation rules", () => {
  it("rejects the treasury contract itself as a destination", async () => {
    await seedTreasury();
    await expect(
      env.allocation.prepareSetAllocationRules(TEST_OWNER, [
        { label: "Self", destination: TEST_CONTRACT_ID, percent: "100" },
      ]),
    ).rejects.toSatisfy((error: unknown) => {
      expect(error).toMatchObject({ code: "ALLOCATION_DESTINATION" });
      return true;
    });
    expect(mocks.prepareContractCall).not.toHaveBeenCalled();
  });

  it("rejects percentages that do not total 100%", async () => {
    await seedTreasury();
    await expect(
      env.allocation.prepareSetAllocationRules(TEST_OWNER, [
        { label: "Ops", destination: TEST_RECIPIENT, percent: "60" },
        { label: "Reserve", destination: TEST_RECIPIENT_2, percent: "30" },
      ]),
    ).rejects.toSatisfy((error: unknown) => {
      expect(error).toMatchObject({ code: "ALLOCATION_TOTAL" });
      return true;
    });
  });

  it("prepares a SET_ALLOCATION_RULES action with no claim", async () => {
    await seedTreasury();
    const prepared = await env.allocation.prepareSetAllocationRules(TEST_OWNER, [
      { label: "Ops", destination: TEST_RECIPIENT, percent: "60" },
      { label: "Reserve", destination: TEST_RECIPIENT_2, percent: "40" },
    ]);
    expect(prepared.kind).toBe("SET_ALLOCATION_RULES");

    const action = await env.prisma.preparedAction.findUniqueOrThrow({
      where: { id: prepared.actionId },
    });
    expect(action.activeKey).toBeNull();
    expect(JSON.parse(action.payload).rules).toHaveLength(2);
  });
});

describe("allocation execution", () => {
  it("splits at base-unit precision and records the run", async () => {
    const treasury = await seedTreasury();
    const { action, run } = await env.allocation.prepareAllocationExecution(TEST_OWNER, "10");

    expect(action.kind).toBe("EXECUTE_ALLOCATION");
    expect(run.status).toBe("PENDING");
    expect(run.totalAmountStroops).toBe("100000000");
    const distributions = run.distributions;
    expect(distributions.map((d) => d.amountStroops)).toEqual(["60000000", "40000000"]);

    const row = await env.prisma.preparedAction.findUniqueOrThrow({ where: { id: action.actionId } });
    expect(row.activeKey).toBe(`allocation:${treasury.id}`);
  });

  it("refuses a second allocation while one is in flight", async () => {
    await seedTreasury();
    const first = await env.allocation.prepareAllocationExecution(TEST_OWNER, "10");

    await expect(
      env.allocation.prepareAllocationExecution(TEST_OWNER, "20"),
    ).rejects.toSatisfy((error: unknown) => {
      expectAppError(error, "ALLOCATION_IN_PROGRESS", 409);
      return true;
    });

    // The rejected attempt must not leave an orphaned run behind.
    const runs = await env.prisma.allocationRun.findMany({});
    expect(runs).toHaveLength(1);
    expect(runs[0].id).toBe(first.run.id);
  });

  it("refuses an allocation larger than the on-chain balance", async () => {
    await seedTreasury();
    mocks.getBalanceOnchain.mockResolvedValue(5_000_000_000n);

    await expect(
      env.allocation.prepareAllocationExecution(TEST_OWNER, "600"),
    ).rejects.toSatisfy((error: unknown) => {
      expectAppError(error, "INSUFFICIENT_BALANCE", 422);
      return true;
    });
    expect(await env.prisma.allocationRun.count()).toBe(0);
    expect(await env.prisma.preparedAction.count()).toBe(0);
  });

  it("refuses to execute without on-chain rules", async () => {
    await seedTreasury();
    mocks.getAllocationRulesOnchain.mockResolvedValue([]);

    await expect(
      env.allocation.prepareAllocationExecution(TEST_OWNER, "10"),
    ).rejects.toSatisfy((error: unknown) => {
      expectAppError(error, "NO_ALLOCATION_RULES", 422);
      return true;
    });
  });

  it("deletes the run when preparing the transaction fails", async () => {
    await seedTreasury();
    mocks.prepareContractCall.mockRejectedValue(new AppError(503, "RPC_UNAVAILABLE", "down"));

    await expect(
      env.allocation.prepareAllocationExecution(TEST_OWNER, "10"),
    ).rejects.toSatisfy((error: unknown) => {
      expectAppError(error, "RPC_UNAVAILABLE", 503);
      return true;
    });
    expect(await env.prisma.allocationRun.count()).toBe(0);
    expect(await env.prisma.preparedAction.count()).toBe(0);
  });

  it("fails the run when the confirmed rules changed before submission", async () => {
    const { Keypair, Account, Operation, TransactionBuilder } = await import(
      "@stellar/stellar-sdk"
    );
    const owner = Keypair.random();
    await seedTreasury({ ownerAddress: owner.publicKey(), contractId: TEST_CONTRACT_ID });
    const { run } = await env.allocation.prepareAllocationExecution(owner.publicKey(), "10");

    // The on-chain rules changed while the transaction waited for a signature.
    mocks.readAllocationRules.mockResolvedValue([
      { label: "Ops", destination: TEST_RECIPIENT, bps: 10_000 },
    ]);

    const tx = new TransactionBuilder(new Account(owner.publicKey(), "1"), {
      fee: "100",
      networkPassphrase: "Test SDF Network ; September 2015",
    })
      .addOperation(Operation.manageData({ name: "kendali_test", value: "1" }))
      .setTimeout(300)
      .build();
    tx.sign(owner);
    const hash = Buffer.from(tx.hash()).toString("hex");

    const preparedRow = await env.prisma.preparedAction.findFirstOrThrow({
      where: { kind: "EXECUTE_ALLOCATION" },
    });
    await env.prisma.preparedAction.update({
      where: { id: preparedRow.id },
      data: { hash },
    });

    const row = await env.action.getActionById(preparedRow.id);
    const result = await env.action.submitAction(row, tx.toXDR(), {
      expectedSigner: owner.publicKey(),
    });

    expect(result.status).toBe("FAILED");
    expect(result.error).toContain("allocation rules changed");

    const runAfter = await env.prisma.allocationRun.findUniqueOrThrow({ where: { id: run.id } });
    expect(runAfter.status).toBe("FAILED");
    const actionAfter = await env.prisma.preparedAction.findUniqueOrThrow({
      where: { id: preparedRow.id },
    });
    expect(actionAfter.activeKey).toBeNull();
  });

  it("records a receipt when an allocation confirms", async () => {
    const treasury = await seedTreasury();
    const { action, run } = await env.allocation.prepareAllocationExecution(TEST_OWNER, "10");
    await env.prisma.preparedAction.update({
      where: { id: action.actionId },
      data: { status: "SUBMITTED", txHash: action.hash },
    });
    mocks.getTransaction.mockResolvedValue({ status: "SUCCESS", ledger: 1111 });

    const row = await env.action.getActionById(action.actionId);
    const reconciled = await env.action.reconcileAction(row);
    expect(reconciled.status).toBe("CONFIRMED");
    expect(reconciled.activeKey).toBeNull();

    const runAfter = await env.prisma.allocationRun.findUniqueOrThrow({ where: { id: run.id } });
    expect(runAfter.status).toBe("CONFIRMED");
    expect(runAfter.txHash).toBe(action.hash);

    const receipts = await env.prisma.receipt.findMany({ where: { treasuryId: treasury.id } });
    expect(receipts).toHaveLength(1);
    expect(receipts[0].metadata).toContain('"kind":"ALLOCATION"');
    expect(await env.prisma.activity.count({ where: { type: "ALLOCATION_EXECUTED" } })).toBe(1);

    // A new allocation is possible again once the claim is released.
    const next = await env.allocation.prepareAllocationExecution(TEST_OWNER, "10");
    expect(next.action.actionId).not.toBe(action.actionId);
  });
});

describe("allocation preview", () => {
  it("previews the split and reports insufficient balance", async () => {
    await seedTreasury();
    mocks.getBalanceOnchain.mockResolvedValue(1_000_000_000n);
    const preview = await env.allocation.previewAllocation(TEST_OWNER, "200");
    expect(preview.sufficientBalance).toBe(false);
    expect(preview.distributions).toHaveLength(2);
    expect(preview.distributions[0].amountStroops).toBe("1200000000");
  });

  it("exposes an in-flight allocation so the page can resume or reconcile it", async () => {
    await seedTreasury();
    const { action } = await env.allocation.prepareAllocationExecution(TEST_OWNER, "10");

    const data = await env.allocation.getAllocationPageData(TEST_OWNER);
    expect(data.pendingAction?.actionId).toBe(action.actionId);
    expect(data.pendingAction?.status).toBe("PREPARED");
    expect(data.pendingAction?.preparedBy).toBe("OWNER");

    // A second attempt is still refused while the action is in flight.
    await expect(
      env.allocation.prepareAllocationExecution(TEST_OWNER, "10"),
    ).rejects.toSatisfy((error: unknown) => {
      expectAppError(error, "ALLOCATION_IN_PROGRESS", 409);
      return true;
    });
  });

  it("releases the claim once an in-flight allocation is confirmed", async () => {
    await seedTreasury();
    const { action } = await env.allocation.prepareAllocationExecution(TEST_OWNER, "10");
    await env.prisma.preparedAction.update({
      where: { id: action.actionId },
      data: { status: "SUBMITTED", txHash: action.hash },
    });
    mocks.getTransaction.mockResolvedValue({ status: "SUCCESS", ledger: 4242 });

    // Reading the page reconciles the submitted action and clears the claim.
    const data = await env.allocation.getAllocationPageData(TEST_OWNER);
    expect(data.pendingAction).toBeNull();
    expect(data.runs[0].status).toBe("CONFIRMED");

    const next = await env.allocation.prepareAllocationExecution(TEST_OWNER, "10");
    expect(next.action.actionId).not.toBe(action.actionId);
  });

  it("does not keep blocking on an expired allocation action", async () => {
    await seedTreasury();
    const { action } = await env.allocation.prepareAllocationExecution(TEST_OWNER, "10");
    await env.prisma.preparedAction.update({
      where: { id: action.actionId },
      data: { expiresAt: new Date(Date.now() - 1_000) },
    });

    // `getAllocationPageData` expires the stale row, so the page shows no
    // pending action and a fresh allocation can be prepared.
    const data = await env.allocation.getAllocationPageData(TEST_OWNER);
    expect(data.pendingAction).toBeNull();
    const next = await env.allocation.prepareAllocationExecution(TEST_OWNER, "10");
    expect(next.action.actionId).not.toBe(action.actionId);
  });

  it("uses the on-chain policy read for chain state", async () => {
    await seedTreasury();
    mocks.readTreasuryChainState.mockResolvedValue({
      balanceStroops: "1000000000",
      policy: {
        perTxLimitStroops: allowedPolicy().perTxLimit.toString(),
        dailyLimitStroops: allowedPolicy().dailyLimit.toString(),
        approvalThresholdStroops: allowedPolicy().approvalThreshold.toString(),
        startHour: 0,
        endHour: 24,
        allowedRecipients: [],
        active: true,
        paused: false,
        dailySpentStroops: "0",
      },
      allocationRules: RULES,
      fetchedAt: new Date().toISOString(),
    });
    const data = await env.allocation.getAllocationPageData(TEST_OWNER);
    expect(data.chainRules).toHaveLength(2);
    expect(data.balanceStroops).toBe("1000000000");
  });
});
