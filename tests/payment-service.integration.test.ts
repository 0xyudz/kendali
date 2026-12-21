import { randomBytes } from "node:crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { AppError } from "@/server/http";
import { bootTestEnv, type TestEnv } from "./helpers/harness";
import {
  TEST_OWNER,
  TEST_RECIPIENT,
  TEST_RECIPIENT_2,
  allowedPolicy,
  seedPayment,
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
    getTreasuryFromFactory: mocks.getTreasuryFromFactory,
    getTreasuryForOwner: mocks.getTreasuryForOwner,
  };
});

let env: TestEnv;

function expectAppError(error: unknown, code: string, status: number): void {
  expect(error).toBeInstanceOf(AppError);
  const appError = error as AppError;
  expect(appError.code).toBe(code);
  expect(appError.status).toBe(status);
}

beforeAll(async () => {
  env = await bootTestEnv("payment");
}, 60_000);

beforeEach(async () => {
  vi.clearAllMocks();
  await env.resetData();
  mocks.readPolicyState.mockResolvedValue({
    policy: allowedPolicy(),
    paused: false,
    dailySpent: 0n,
  });
  mocks.getTransaction.mockResolvedValue({ status: "NOT_FOUND" });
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

describe("proposal creation", () => {
  it("derives the source on the server and auto-approves below the threshold", async () => {
    await seedTreasury();
    const { payment, idempotent } = await env.payment.createOwnerPayment(TEST_OWNER, {
      recipient: TEST_RECIPIENT,
      amount: "10",
      description: "Design work",
    });

    expect(idempotent).toBe(false);
    expect(payment.source).toBe("OWNER");
    // 10 XLM = 100,000,000 stroops, below the 2,500,000,000 threshold.
    expect(payment.status).toBe("APPROVED");
    expect(payment.amountStroops).toBe("100000000");
    expect(payment.policySnapshot?.requiresOwnerApproval).toBe(false);
  });

  it("requires owner approval at or above the threshold", async () => {
    await seedTreasury();
    mocks.readPolicyState.mockResolvedValue({
      policy: allowedPolicy({ perTxLimit: 500_000_000_000n, dailyLimit: 500_000_000_000n }),
      paused: false,
      dailySpent: 0n,
    });
    const { payment } = await env.payment.createOwnerPayment(TEST_OWNER, {
      recipient: TEST_RECIPIENT,
      amount: "300",
      description: "Large invoice",
    });
    expect(payment.status).toBe("PENDING_APPROVAL");
    expect(payment.policySnapshot?.requiresOwnerApproval).toBe(true);
  });

  it("never auto-approves an AI proposal, even for a tiny amount", async () => {
    await seedTreasury();
    const { payment } = await env.payment.createAssistantPayment(TEST_OWNER, {
      recipient: TEST_RECIPIENT,
      amount: "1",
      description: "AI extracted invoice",
      invoiceReference: "INV-1042",
    });

    expect(payment.source).toBe("AI");
    expect(payment.status).toBe("PENDING_APPROVAL");
    expect(payment.invoiceReference).toBe("INV-1042");
    // The policy itself would have allowed it without approval.
    expect(payment.policySnapshot?.allowed).toBe(true);
    expect(payment.policySnapshot?.requiresOwnerApproval).toBe(false);
  });

  it("rejects a payment the on-chain policy does not allow", async () => {
    await seedTreasury();
    mocks.readPolicyState.mockResolvedValue({
      policy: allowedPolicy({ perTxLimit: 50_000_000n }),
      paused: false,
      dailySpent: 0n,
    });

    await expect(
      env.payment.createOwnerPayment(TEST_OWNER, {
        recipient: TEST_RECIPIENT,
        amount: "10",
        description: "Over per-tx limit",
      }),
    ).rejects.toSatisfy((error: unknown) => {
      expectAppError(error, "PAYMENT_NOT_ALLOWED", 422);
      return true;
    });
    expect(await env.prisma.payment.count()).toBe(0);
  });

  it("rejects a paused treasury", async () => {
    await seedTreasury();
    mocks.readPolicyState.mockResolvedValue({
      policy: allowedPolicy(),
      paused: true,
      dailySpent: 0n,
    });

    await expect(
      env.payment.createOwnerPayment(TEST_OWNER, {
        recipient: TEST_RECIPIENT,
        amount: "1",
        description: "Paused treasury",
      }),
    ).rejects.toSatisfy((error: unknown) => {
      expectAppError(error, "PAYMENT_NOT_ALLOWED", 422);
      return true;
    });
  });
});

describe("idempotency", () => {
  it("replays the same proposal for a repeated key", async () => {
    await seedTreasury();
    const input = {
      recipient: TEST_RECIPIENT,
      amount: "10",
      description: "Design work",
      idempotencyKey: "inv-1042",
    };

    const first = await env.payment.createOwnerPayment(TEST_OWNER, input);
    const second = await env.payment.createOwnerPayment(TEST_OWNER, input);

    expect(first.idempotent).toBe(false);
    expect(second.idempotent).toBe(true);
    expect(second.payment.id).toBe(first.payment.id);
    expect(await env.prisma.payment.count()).toBe(1);
  });

  it("rejects reusing a key for a different proposal", async () => {
    await seedTreasury();
    await env.payment.createOwnerPayment(TEST_OWNER, {
      recipient: TEST_RECIPIENT,
      amount: "10",
      description: "Design work",
      idempotencyKey: "inv-1042",
    });

    await expect(
      env.payment.createOwnerPayment(TEST_OWNER, {
        recipient: TEST_RECIPIENT_2,
        amount: "10",
        description: "Design work",
        idempotencyKey: "inv-1042",
      }),
    ).rejects.toSatisfy((error: unknown) => {
      expectAppError(error, "IDEMPOTENCY_KEY_REUSED", 409);
      return true;
    });
  });
});

describe("owner payment execution", () => {
  it("prepares a PAY action with a payment claim and reuses it on retry", async () => {
    const treasury = await seedTreasury();
    const payment = await seedPayment({ treasuryId: treasury.id });

    const first = await env.payment.prepareOwnerPaymentExecution(TEST_OWNER, payment.id);
    const second = await env.payment.prepareOwnerPaymentExecution(TEST_OWNER, payment.id);

    expect(second.actionId).toBe(first.actionId);
    expect(mocks.prepareContractCall).toHaveBeenCalledTimes(1);

    const actions = await env.prisma.preparedAction.findMany({
      where: { paymentId: payment.id },
    });
    expect(actions).toHaveLength(1);
    expect(actions[0].activeKey).toBe(`payment:${payment.id}`);
    expect(actions[0].kind).toBe("PAY");
    expect(actions[0].status).toBe("PREPARED");
  });

  it("refuses to prepare a second transaction while one is already submitted", async () => {
    const treasury = await seedTreasury();
    const payment = await seedPayment({ treasuryId: treasury.id });
    const prepared = await env.payment.prepareOwnerPaymentExecution(TEST_OWNER, payment.id);

    await env.prisma.preparedAction.update({
      where: { id: prepared.actionId },
      data: { status: "SUBMITTED", txHash: prepared.hash },
    });

    await expect(
      env.payment.prepareOwnerPaymentExecution(TEST_OWNER, payment.id),
    ).rejects.toSatisfy((error: unknown) => {
      expectAppError(error, "PAYMENT_EXECUTION_PENDING", 409);
      return true;
    });
    expect(await env.prisma.preparedAction.count({ where: { paymentId: payment.id } })).toBe(1);
  });

  it("refuses to execute a rejected or expired proposal", async () => {
    const treasury = await seedTreasury();
    const rejected = await seedPayment({ treasuryId: treasury.id, status: "REJECTED" });

    await expect(
      env.payment.prepareOwnerPaymentExecution(TEST_OWNER, rejected.id),
    ).rejects.toSatisfy((error: unknown) => {
      expectAppError(error, "PAYMENT_NOT_EXECUTABLE", 409);
      return true;
    });

    const expired = await seedPayment({
      treasuryId: treasury.id,
      status: "APPROVED",
      expiresAt: new Date(Date.now() - 1_000),
    });
    await expect(
      env.payment.prepareOwnerPaymentExecution(TEST_OWNER, expired.id),
    ).rejects.toSatisfy((error: unknown) => {
      expectAppError(error, "PAYMENT_NOT_EXECUTABLE", 409);
      return true;
    });
    const expiredAfter = await env.prisma.payment.findUniqueOrThrow({
      where: { id: expired.id },
    });
    expect(expiredAfter.status).toBe("EXPIRED");
  });

  it("re-checks the live policy before preparing execution", async () => {
    const treasury = await seedTreasury();
    const payment = await seedPayment({ treasuryId: treasury.id });
    mocks.readPolicyState.mockResolvedValue({
      policy: allowedPolicy({ allowedRecipients: [TEST_RECIPIENT_2] }),
      paused: false,
      dailySpent: 0n,
    });

    await expect(
      env.payment.prepareOwnerPaymentExecution(TEST_OWNER, payment.id),
    ).rejects.toSatisfy((error: unknown) => {
      expectAppError(error, "PAYMENT_NOT_ALLOWED", 422);
      return true;
    });
    expect(await env.prisma.preparedAction.count()).toBe(0);
  });
});

describe("rejectPayment", () => {
  it("cancels a prepared action and releases its claim", async () => {
    const treasury = await seedTreasury();
    const payment = await seedPayment({ treasuryId: treasury.id });
    const prepared = await env.payment.prepareOwnerPaymentExecution(TEST_OWNER, payment.id);

    const rejected = await env.payment.rejectPayment(TEST_OWNER, payment.id, "Duplicate invoice");
    expect(rejected.status).toBe("REJECTED");
    expect(rejected.failureReason).toBe("Duplicate invoice");

    const action = await env.prisma.preparedAction.findUniqueOrThrow({
      where: { id: prepared.actionId },
    });
    expect(action.status).toBe("EXPIRED");
    expect(action.activeKey).toBeNull();
    expect(action.error).toContain("rejected");
  });

  it("refuses to reject while a transaction is already submitted", async () => {
    const treasury = await seedTreasury();
    const payment = await seedPayment({ treasuryId: treasury.id });
    const prepared = await env.payment.prepareOwnerPaymentExecution(TEST_OWNER, payment.id);

    await env.prisma.preparedAction.update({
      where: { id: prepared.actionId },
      data: { status: "SUBMITTED", txHash: prepared.hash },
    });

    await expect(
      env.payment.rejectPayment(TEST_OWNER, payment.id),
    ).rejects.toSatisfy((error: unknown) => {
      expectAppError(error, "PAYMENT_EXECUTION_PENDING", 409);
      return true;
    });
    const paymentAfter = await env.prisma.payment.findUniqueOrThrow({ where: { id: payment.id } });
    expect(paymentAfter.status).toBe("APPROVED");
  });

  it("refuses to reject a payment that was already confirmed", async () => {
    const treasury = await seedTreasury();
    const payment = await seedPayment({ treasuryId: treasury.id, status: "CONFIRMED" });

    await expect(
      env.payment.rejectPayment(TEST_OWNER, payment.id),
    ).rejects.toSatisfy((error: unknown) => {
      expectAppError(error, "PAYMENT_NOT_REJECTABLE", 409);
      return true;
    });
  });

  it("keeps a terminal payment status when its transaction confirms later", async () => {
    const treasury = await seedTreasury();
    const payment = await seedPayment({ treasuryId: treasury.id });
    const prepared = await env.payment.prepareOwnerPaymentExecution(TEST_OWNER, payment.id);

    await env.payment.rejectPayment(TEST_OWNER, payment.id);

    // The already-signed transaction reaches the network anyway.
    await env.prisma.preparedAction.update({
      where: { id: prepared.actionId },
      data: { status: "SUBMITTED", txHash: prepared.hash, activeKey: null },
    });
    mocks.getTransaction.mockResolvedValue({ status: "SUCCESS", ledger: 321 });

    const action = await env.prisma.preparedAction.findUniqueOrThrow({
      where: { id: prepared.actionId },
    });
    const reconciled = await env.action.reconcileAction(action);
    expect(reconciled.status).toBe("CONFIRMED");

    const paymentAfter = await env.prisma.payment.findUniqueOrThrow({ where: { id: payment.id } });
    expect(paymentAfter.status).toBe("REJECTED");
    expect(await env.prisma.receipt.count({ where: { paymentId: payment.id } })).toBe(1);
  });
});

describe("payments page data", () => {
  it("attaches the pending action and reconciles a confirmed one", async () => {
    const treasury = await seedTreasury();
    const payment = await seedPayment({ treasuryId: treasury.id });
    const prepared = await env.payment.prepareOwnerPaymentExecution(TEST_OWNER, payment.id);

    mocks.readTreasuryChainState.mockResolvedValue({
      balanceStroops: "1000000000",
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

    const before = await env.payment.getPaymentsPageData(TEST_OWNER);
    expect(before.payments[0].pendingAction?.actionId).toBe(prepared.actionId);
    expect(before.payments[0].pendingAction?.status).toBe("PREPARED");

    await env.prisma.preparedAction.update({
      where: { id: prepared.actionId },
      data: { status: "SUBMITTED", txHash: prepared.hash },
    });
    mocks.getTransaction.mockResolvedValue({ status: "SUCCESS", ledger: 808 });

    const after = await env.payment.getPaymentsPageData(TEST_OWNER);
    expect(after.payments[0].status).toBe("CONFIRMED");
    expect(after.payments[0].pendingAction).toBeNull();
    expect(after.payments[0].receiptId).toBeTruthy();
  });
});
