import { randomBytes } from "node:crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { AppError } from "@/server/http";
import { bootTestEnv, type TestEnv } from "./helpers/harness";
import {
  TEST_AGENT_ADDRESS,
  TEST_CONTRACT_ID,
  TEST_OWNER,
  TEST_RECIPIENT,
  allowedPolicy,
  seedAgent,
  seedPayment,
  seedTreasury,
} from "./helpers/test-db";

const mocks = vi.hoisted(() => ({
  getTransaction: vi.fn(),
  getLedgerEntries: vi.fn(),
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
      getTransaction: mocks.getTransaction,
      getLedgerEntries: mocks.getLedgerEntries,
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

const CREATE_INPUT = {
  assetCode: "XLM",
  perTxLimit: "100",
  dailyLimit: "500",
  approvalThreshold: "250",
  startHour: 0,
  endHour: 24,
  allowedRecipients: [],
  active: true,
};

function chainState() {
  return {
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
  };
}

function expectAppError(error: unknown, code: string, status: number): void {
  expect(error).toBeInstanceOf(AppError);
  const appError = error as AppError;
  expect(appError.code).toBe(code);
  expect(appError.status).toBe(status);
}

beforeAll(async () => {
  env = await bootTestEnv("pending");
}, 60_000);

beforeEach(async () => {
  vi.clearAllMocks();
  await env.resetData();
  mocks.readPolicyState.mockResolvedValue({
    policy: allowedPolicy(),
    paused: false,
    dailySpent: 0n,
  });
  mocks.readAgentState.mockResolvedValue({
    permission: {
      perTxLimit: 500_000_000n,
      dailyLimit: 1_000_000_000n,
      canExecute: true,
      active: true,
    },
    spentToday: 0n,
  });
  mocks.readTreasuryChainState.mockResolvedValue(chainState());
  mocks.getLedgerEntries.mockResolvedValue({
    latestLedger: 100,
    entries: [{ liveUntilLedgerSeq: 500_000 }],
  });
  mocks.getTransaction.mockResolvedValue({ status: "NOT_FOUND" });
  mocks.getRpcAccount.mockResolvedValue({ accountId: TEST_OWNER, sequenceNumber: () => "1" });
  mocks.prepareContractCall.mockImplementation(async () => ({
    xdr: "AAAA-prepared-xdr",
    hash: randomBytes(32).toString("hex"),
    expiresAt: new Date(Date.now() + 300_000),
    fee: "100",
  }));
});

afterAll(async () => {
  await env.db.cleanup();
});

describe("treasury deployment resume", () => {
  it("exposes a prepared deployment on the treasury page", async () => {
    const prepared = await env.treasury.prepareCreateTreasury(TEST_OWNER, CREATE_INPUT);

    const page = await env.treasury.getTreasuryPageData(TEST_OWNER);
    expect(page.treasury).toBeNull();
    expect(page.pendingAction?.actionId).toBe(prepared.actionId);
    expect(page.pendingAction?.status).toBe("PREPARED");
    expect(page.pendingAction?.preparedBy).toBe("OWNER");
  });

  it("refuses a second deployment while the first is still waiting for a signature", async () => {
    await env.treasury.prepareCreateTreasury(TEST_OWNER, CREATE_INPUT);

    await expect(
      env.treasury.prepareCreateTreasury(TEST_OWNER, CREATE_INPUT),
    ).rejects.toSatisfy((error: unknown) => {
      expectAppError(error, "ACTION_IN_PROGRESS", 409);
      return true;
    });
  });

  it("records the treasury and clears the pending action once the deployment confirms", async () => {
    const prepared = await env.treasury.prepareCreateTreasury(TEST_OWNER, CREATE_INPUT);
    await env.prisma.preparedAction.update({
      where: { id: prepared.actionId },
      data: { status: "SUBMITTED", txHash: prepared.hash },
    });
    mocks.getTransaction.mockResolvedValue({ status: "SUCCESS", ledger: 900 });
    mocks.getTreasuryFromFactory.mockResolvedValue(TEST_CONTRACT_ID);

    const page = await env.treasury.getTreasuryPageData(TEST_OWNER);
    expect(page.pendingAction).toBeNull();
    expect(page.treasury?.contractId).toBe(TEST_CONTRACT_ID);
    expect(await env.prisma.policyVersion.count()).toBe(1);
  });

  it("releases the claim when the prepared deployment expires", async () => {
    const prepared = await env.treasury.prepareCreateTreasury(TEST_OWNER, CREATE_INPUT);
    await env.prisma.preparedAction.update({
      where: { id: prepared.actionId },
      data: { expiresAt: new Date(Date.now() - 1_000) },
    });

    const page = await env.treasury.getTreasuryPageData(TEST_OWNER);
    expect(page.pendingAction).toBeNull();
    const again = await env.treasury.prepareCreateTreasury(TEST_OWNER, CREATE_INPUT);
    expect(again.actionId).not.toBe(prepared.actionId);
  });
});

describe("payment action signer scope", () => {
  it("never hands an agent-prepared transaction to the owner to sign", async () => {
    const treasury = await seedTreasury();
    const agent = await seedAgent({
      treasuryId: treasury.id,
      apiKeyHash: env.agent.hashApiKey(`kd_${randomBytes(32).toString("hex")}`),
      status: "ACTIVE",
    });
    const payment = await seedPayment({
      treasuryId: treasury.id,
      agentId: agent.id,
      source: "AGENT",
      status: "APPROVED",
      createdByAddress: agent.stellarAddress,
    });

    const agentAction = await env.payment.prepareAgentPaymentExecution(
      agent,
      treasury,
      payment.id,
    );

    await expect(
      env.payment.prepareOwnerPaymentExecution(TEST_OWNER, payment.id),
    ).rejects.toSatisfy((error: unknown) => {
      expectAppError(error, "PAYMENT_ACTION_OTHER_SIGNER", 409);
      return true;
    });

    const page = await env.payment.getPaymentsPageData(TEST_OWNER);
    expect(page.payments[0].pendingAction?.actionId).toBe(agentAction.actionId);
    expect(page.payments[0].pendingAction?.preparedBy).toBe("AGENT");
    // Still exactly one action: the owner's attempt did not prepare a second one.
    expect(await env.prisma.preparedAction.count()).toBe(1);
  });

  it("never hands an owner-prepared transaction to the agent to sign", async () => {
    const treasury = await seedTreasury();
    const agent = await seedAgent({
      treasuryId: treasury.id,
      apiKeyHash: env.agent.hashApiKey(`kd_${randomBytes(32).toString("hex")}`),
      status: "ACTIVE",
    });
    const payment = await seedPayment({
      treasuryId: treasury.id,
      agentId: agent.id,
      source: "AGENT",
      status: "APPROVED",
      createdByAddress: agent.stellarAddress,
    });

    const ownerAction = await env.payment.prepareOwnerPaymentExecution(TEST_OWNER, payment.id);

    await expect(
      env.payment.prepareAgentPaymentExecution(agent, treasury, payment.id),
    ).rejects.toSatisfy((error: unknown) => {
      expectAppError(error, "PAYMENT_ACTION_OTHER_SIGNER", 409);
      return true;
    });

    const page = await env.payment.getPaymentsPageData(TEST_OWNER);
    expect(page.payments[0].pendingAction?.actionId).toBe(ownerAction.actionId);
    expect(page.payments[0].pendingAction?.preparedBy).toBe("OWNER");
  });
});

describe("single payment read paths", () => {
  it("attaches the pending action on the owner detail route", async () => {
    const treasury = await seedTreasury();
    const payment = await seedPayment({ treasuryId: treasury.id, status: "APPROVED" });
    const prepared = await env.payment.prepareOwnerPaymentExecution(TEST_OWNER, payment.id);

    const detail = await env.payment.getOwnerPaymentDTO(TEST_OWNER, payment.id);
    expect(detail.pendingAction?.actionId).toBe(prepared.actionId);
    expect(detail.pendingAction?.status).toBe("PREPARED");
    expect(detail.pendingAction?.preparedBy).toBe("OWNER");
  });

  it("reconciles a confirmed action before returning the owner detail", async () => {
    const treasury = await seedTreasury();
    const payment = await seedPayment({ treasuryId: treasury.id, status: "APPROVED" });
    const prepared = await env.payment.prepareOwnerPaymentExecution(TEST_OWNER, payment.id);
    await env.prisma.preparedAction.update({
      where: { id: prepared.actionId },
      data: { status: "SUBMITTED", txHash: prepared.hash },
    });
    mocks.getTransaction.mockResolvedValue({ status: "SUCCESS", ledger: 777 });

    const detail = await env.payment.getOwnerPaymentDTO(TEST_OWNER, payment.id);
    expect(detail.status).toBe("CONFIRMED");
    expect(detail.pendingAction).toBeNull();
    expect(detail.receiptId).toBeTruthy();
  });

  it("attaches the pending action on the agent list and detail routes", async () => {
    const treasury = await seedTreasury();
    const agent = await seedAgent({
      treasuryId: treasury.id,
      apiKeyHash: env.agent.hashApiKey(`kd_${randomBytes(32).toString("hex")}`),
      status: "ACTIVE",
    });
    const payment = await seedPayment({
      treasuryId: treasury.id,
      agentId: agent.id,
      source: "AGENT",
      status: "APPROVED",
      createdByAddress: agent.stellarAddress,
    });
    const prepared = await env.payment.prepareAgentPaymentExecution(agent, treasury, payment.id);

    const detail = await env.payment.getAgentPayment(agent.id, treasury.id, payment.id);
    expect(detail.pendingAction?.actionId).toBe(prepared.actionId);
    expect(detail.pendingAction?.preparedBy).toBe("AGENT");

    const list = await env.payment.getAgentPayments(agent.id, treasury.id);
    expect(list[0].pendingAction?.actionId).toBe(prepared.actionId);
  });

  it("expires a stale agent proposal instead of returning it as approved", async () => {
    const treasury = await seedTreasury();
    const agent = await seedAgent({
      treasuryId: treasury.id,
      apiKeyHash: env.agent.hashApiKey(`kd_${randomBytes(32).toString("hex")}`),
      status: "ACTIVE",
    });
    const payment = await seedPayment({
      treasuryId: treasury.id,
      agentId: agent.id,
      source: "AGENT",
      status: "APPROVED",
      createdByAddress: agent.stellarAddress,
    });
    await env.prisma.payment.update({
      where: { id: payment.id },
      data: { expiresAt: new Date(Date.now() - 1_000) },
    });

    const detail = await env.payment.getAgentPayment(agent.id, treasury.id, payment.id);
    expect(detail.status).toBe("EXPIRED");
  });
});
