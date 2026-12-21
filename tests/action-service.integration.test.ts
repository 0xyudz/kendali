import { randomBytes } from "node:crypto";
import {
  Account,
  Keypair,
  Operation,
  TransactionBuilder,
} from "@stellar/stellar-sdk";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { AppError } from "@/server/http";
import { bootTestEnv, type TestEnv } from "./helpers/harness";
import {
  TEST_CONTRACT_ID,
  TEST_OWNER,
  TEST_RECIPIENT,
  allowedPolicy,
  seedPayment,
  seedTreasury,
} from "./helpers/test-db";

const mocks = vi.hoisted(() => ({
  getTransaction: vi.fn(),
  sendTransaction: vi.fn(),
  prepareContractCall: vi.fn(),
  prepareRestoreForCall: vi.fn(),
  getRpcAccount: vi.fn(),
  readPolicyState: vi.fn(),
  readAllocationRules: vi.fn(),
  readAgentState: vi.fn(),
  readTreasuryChainState: vi.fn(),
  getTreasuryFromFactory: vi.fn(),
  getTreasuryForOwner: vi.fn(),
}));

vi.mock("@/server/stellar/client", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/server/stellar/client")>();
  return {
    ...actual,
    getRpcServer: () => ({
      getTransaction: mocks.getTransaction,
      sendTransaction: mocks.sendTransaction,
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
    readAllocationRules: mocks.readAllocationRules,
    readAgentState: mocks.readAgentState,
    readTreasuryChainState: mocks.readTreasuryChainState,
    getTreasuryFromFactory: mocks.getTreasuryFromFactory,
    getTreasuryForOwner: mocks.getTreasuryForOwner,
  };
});

let env: TestEnv;

function preparedCall(overrides: Partial<{ expiresAt: Date; hash: string }> = {}) {
  return {
    xdr: "AAAA-prepared-xdr",
    hash: overrides.hash ?? randomBytes(32).toString("hex"),
    expiresAt: overrides.expiresAt ?? new Date(Date.now() + 300_000),
    fee: "100",
  };
}

function payPayload(payment: {
  id: string;
  recipient: string;
  amount: string;
  description: string;
  onchainRef: string;
}) {
  return {
    paymentId: payment.id,
    recipient: payment.recipient,
    amountStroops: payment.amount,
    description: payment.description,
    paymentRef: payment.onchainRef,
    executor: TEST_OWNER,
  };
}

async function preparePayAction(payment: Awaited<ReturnType<typeof seedPayment>>, prepared = preparedCall()) {
  return env.action.prepareAction({
    kind: "PAY",
    ownerAddress: TEST_OWNER,
    treasuryId: payment.treasuryId,
    agentId: null,
    paymentId: payment.id,
    activeKey: `payment:${payment.id}`,
    signerAddress: TEST_OWNER,
    contractId: TEST_CONTRACT_ID,
    method: "pay",
    args: [],
    payload: payPayload(payment),
    prepared,
  });
}

function expectAppError(error: unknown, code: string, status: number): void {
  expect(error).toBeInstanceOf(AppError);
  const appError = error as AppError;
  expect(appError.code).toBe(code);
  expect(appError.status).toBe(status);
}

beforeAll(async () => {
  env = await bootTestEnv("action");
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
});

afterAll(async () => {
  await env.db.cleanup();
});

describe("prepared action claims", () => {
  it("rejects a second action for a claim that is still active", async () => {
    const treasury = await seedTreasury();
    const payment = await seedPayment({ treasuryId: treasury.id });

    await preparePayAction(payment);

    await expect(preparePayAction(payment)).rejects.toSatisfy((error: unknown) => {
      expectAppError(error, "ACTION_IN_PROGRESS", 409);
      return true;
    });
  });

  it("expires a stale PREPARED claim and lets the item be prepared again", async () => {
    const treasury = await seedTreasury();
    const payment = await seedPayment({ treasuryId: treasury.id });

    const first = await preparePayAction(
      payment,
      preparedCall({ expiresAt: new Date(Date.now() - 1_000) }),
    );

    const second = await preparePayAction(payment);
    expect(second.actionId).not.toBe(first.actionId);

    const old = await env.prisma.preparedAction.findUniqueOrThrow({
      where: { id: first.actionId },
    });
    expect(old.status).toBe("EXPIRED");
    expect(old.activeKey).toBeNull();
  });

  it("releases the claim when a prepared action expires via markExpired", async () => {
    const treasury = await seedTreasury();
    const payment = await seedPayment({ treasuryId: treasury.id });
    const prepared = await preparePayAction(payment);
    const row = await env.action.getActionById(prepared.actionId);

    const expired = await env.action.markExpired(row);
    expect(expired.status).toBe("EXPIRED");
    expect(expired.activeKey).toBeNull();
    // The proposal itself stays open so the owner can prepare a fresh execution.
    const paymentAfter = await env.prisma.payment.findUniqueOrThrow({ where: { id: payment.id } });
    expect(paymentAfter.status).toBe("APPROVED");

    const again = await preparePayAction(payment);
    expect(again.actionId).not.toBe(prepared.actionId);
  });

  it("releases the claim when a submitted action fails", async () => {
    const treasury = await seedTreasury();
    const payment = await seedPayment({ treasuryId: treasury.id });
    const prepared = await preparePayAction(payment);

    await env.prisma.preparedAction.update({
      where: { id: prepared.actionId },
      data: { status: "SUBMITTED" },
    });
    mocks.getTransaction.mockResolvedValue({ status: "FAILED" });

    const row = await env.action.getActionById(prepared.actionId);
    const reconciled = await env.action.reconcileAction(row);

    expect(reconciled.status).toBe("FAILED");
    expect(reconciled.activeKey).toBeNull();
    const paymentAfter = await env.prisma.payment.findUniqueOrThrow({ where: { id: payment.id } });
    expect(paymentAfter.status).toBe("FAILED");
    expect(paymentAfter.failureReason).toBeTruthy();
  });
});

describe("confirmed PAY effects", () => {
  it("records payment, activity and receipt exactly once", async () => {
    const treasury = await seedTreasury();
    const payment = await seedPayment({ treasuryId: treasury.id });
    const prepared = await preparePayAction(payment);

    await env.prisma.preparedAction.update({
      where: { id: prepared.actionId },
      data: { status: "SUBMITTED" },
    });
    mocks.getTransaction.mockResolvedValue({ status: "SUCCESS", ledger: 555 });

    const stale = await env.action.getActionById(prepared.actionId);
    const first = await env.action.reconcileAction(stale);
    expect(first.status).toBe("CONFIRMED");
    expect(first.activeKey).toBeNull();

    // Replaying the same stale row must not duplicate any side effect.
    const second = await env.action.reconcileAction(stale);
    expect(second.status).toBe("CONFIRMED");

    const paymentAfter = await env.prisma.payment.findUniqueOrThrow({ where: { id: payment.id } });
    expect(paymentAfter.status).toBe("CONFIRMED");
    expect(paymentAfter.txHash).toBe(first.hash);

    expect(await env.prisma.activity.count({ where: { treasuryId: treasury.id } })).toBe(1);
    const receipts = await env.prisma.receipt.findMany({ where: { treasuryId: treasury.id } });
    expect(receipts).toHaveLength(1);
    expect(receipts[0].paymentId).toBe(payment.id);
    expect(receipts[0].recipient).toBe(TEST_RECIPIENT);
    expect(receipts[0].amount).toBe(payment.amount);
    expect(receipts[0].status).toBe("CONFIRMED");
  });

  it("does not resurrect a rejected payment when its transaction confirms", async () => {
    const treasury = await seedTreasury();
    const payment = await seedPayment({ treasuryId: treasury.id, status: "REJECTED" });
    const prepared = await preparePayAction(payment);

    await env.prisma.preparedAction.update({
      where: { id: prepared.actionId },
      data: { status: "SUBMITTED" },
    });
    mocks.getTransaction.mockResolvedValue({ status: "SUCCESS", ledger: 777 });

    const row = await env.action.getActionById(prepared.actionId);
    const reconciled = await env.action.reconcileAction(row);
    expect(reconciled.status).toBe("CONFIRMED");

    const paymentAfter = await env.prisma.payment.findUniqueOrThrow({ where: { id: payment.id } });
    expect(paymentAfter.status).toBe("REJECTED");
    expect(paymentAfter.txHash).toBe(reconciled.hash);

    // The chain moved funds, so a receipt and activity still record the transfer.
    const receipts = await env.prisma.receipt.findMany({ where: { treasuryId: treasury.id } });
    expect(receipts).toHaveLength(1);
    const activity = await env.prisma.activity.findFirstOrThrow({
      where: { treasuryId: treasury.id },
    });
    expect(activity.type).toBe("PAYMENT");
    expect(JSON.parse(activity.metadata ?? "{}").localStatus).toBe("REJECTED");
  });

  it("records an audit activity when a TTL renewal confirms", async () => {
    const treasury = await seedTreasury();
    const prepared = await env.action.prepareAction({
      kind: "RENEW_TTL",
      ownerAddress: TEST_OWNER,
      treasuryId: treasury.id,
      agentId: null,
      signerAddress: TEST_OWNER,
      contractId: treasury.contractId,
      method: "renew_executed_refs",
      args: [],
      payload: { method: "renew_executed_refs", restored: false, referenceCount: 2 },
      prepared: preparedCall(),
    });

    await env.prisma.preparedAction.update({
      where: { id: prepared.actionId },
      data: { status: "SUBMITTED" },
    });
    mocks.getTransaction.mockResolvedValue({ status: "SUCCESS", ledger: 900 });

    const row = await env.action.getActionById(prepared.actionId);
    const reconciled = await env.action.reconcileAction(row);
    expect(reconciled.status).toBe("CONFIRMED");

    const activity = await env.prisma.activity.findFirstOrThrow({
      where: { treasuryId: treasury.id },
    });
    expect(activity.type).toBe("STATE_RENEWED");
    expect(JSON.parse(activity.metadata ?? "{}")).toMatchObject({
      method: "renew_executed_refs",
      restored: false,
      referenceCount: 2,
    });
    expect(await env.prisma.receipt.count()).toBe(0);
  });

  it("keeps the renewal effect when the confirmed action is polled again", async () => {
    const treasury = await seedTreasury();
    const prepared = await env.action.prepareAction({
      kind: "RENEW_TTL",
      ownerAddress: TEST_OWNER,
      treasuryId: treasury.id,
      agentId: null,
      signerAddress: TEST_OWNER,
      contractId: treasury.contractId,
      method: "extendFootprintTtl",
      args: [],
      payload: {
        method: "extendFootprintTtl",
        restored: false,
        referenceCount: 0,
        keeperSupported: false,
      },
      prepared: preparedCall(),
    });

    await env.prisma.preparedAction.update({
      where: { id: prepared.actionId },
      data: { status: "SUBMITTED" },
    });
    mocks.getTransaction.mockResolvedValue({ status: "SUCCESS", ledger: 901 });

    const row = await env.action.getActionById(prepared.actionId);
    const reconciled = await env.action.reconcileAction(row);
    expect(reconciled.status).toBe("CONFIRMED");

    // Polling the action again (what the UI does after submitting) must return
    // the same effect instead of `null`, otherwise the client cannot tell a
    // legacy footprint extension from a keeper renewal.
    const polled = await env.action.reconcileAndDescribe(
      await env.action.getActionById(prepared.actionId),
    );
    expect(polled.status).toBe("CONFIRMED");
    expect(polled.result).toMatchObject({ restored: false, keeperSupported: false });
    expect(polled.result?.activityId).toEqual(expect.any(String));
  });
});

describe("submitAction guards", () => {
  async function buildSignedTransaction(source: Keypair) {
    const account = new Account(source.publicKey(), "1");
    const tx = new TransactionBuilder(account, {
      fee: "100",
      networkPassphrase: "Test SDF Network ; September 2015",
    })
      .addOperation(Operation.manageData({ name: "kendali_test", value: "1" }))
      .setTimeout(300)
      .build();
    tx.sign(source);
    return {
      signedXdr: tx.toXDR(),
      hash: Buffer.from(tx.hash()).toString("hex"),
    };
  }

  it("submits a validly signed action and confirms it", async () => {
    const owner = Keypair.random();
    await env.prisma.user.create({ data: { address: owner.publicKey() } });
    const treasury = await seedTreasury({
      ownerAddress: owner.publicKey(),
      contractId: TEST_CONTRACT_ID,
    });
    const payment = await seedPayment({
      treasuryId: treasury.id,
      createdByAddress: owner.publicKey(),
    });
    const signed = await buildSignedTransaction(owner);

    const prepared = await env.action.prepareAction({
      kind: "PAY",
      ownerAddress: owner.publicKey(),
      treasuryId: treasury.id,
      agentId: null,
      paymentId: payment.id,
      activeKey: `payment:${payment.id}`,
      signerAddress: owner.publicKey(),
      contractId: treasury.contractId,
      method: "pay",
      args: [],
      payload: {
        paymentId: payment.id,
        recipient: payment.recipient,
        amountStroops: payment.amount,
        description: payment.description,
        paymentRef: payment.onchainRef,
        executor: owner.publicKey(),
      },
      prepared: preparedCall({ hash: signed.hash }),
    });

    mocks.sendTransaction.mockResolvedValue({ status: "PENDING", hash: signed.hash });
    mocks.getTransaction.mockResolvedValue({ status: "SUCCESS", ledger: 4242 });

    const row = await env.action.getActionById(prepared.actionId);
    const result = await env.action.submitAction(row, signed.signedXdr, {
      expectedSigner: owner.publicKey(),
    });

    expect(result.status).toBe("CONFIRMED");
    expect(result.ledger).toBe(4242);
    const paymentAfter = await env.prisma.payment.findUniqueOrThrow({ where: { id: payment.id } });
    expect(paymentAfter.status).toBe("CONFIRMED");
    expect(paymentAfter.txHash).toBe(signed.hash);
    const actionAfter = await env.prisma.preparedAction.findUniqueOrThrow({
      where: { id: prepared.actionId },
    });
    expect(actionAfter.activeKey).toBeNull();
  });

  it("rejects a signature from an account that is not the expected signer", async () => {
    const owner = Keypair.random();
    const stranger = Keypair.random();
    await env.prisma.user.create({ data: { address: owner.publicKey() } });
    const treasury = await seedTreasury({
      ownerAddress: owner.publicKey(),
      contractId: TEST_CONTRACT_ID,
    });
    const payment = await seedPayment({
      treasuryId: treasury.id,
      createdByAddress: owner.publicKey(),
    });
    const signed = await buildSignedTransaction(stranger);

    const prepared = await env.action.prepareAction({
      kind: "PAY",
      ownerAddress: owner.publicKey(),
      treasuryId: treasury.id,
      agentId: null,
      paymentId: payment.id,
      activeKey: `payment:${payment.id}`,
      signerAddress: owner.publicKey(),
      contractId: treasury.contractId,
      method: "pay",
      args: [],
      payload: {
        paymentId: payment.id,
        recipient: payment.recipient,
        amountStroops: payment.amount,
        description: payment.description,
        paymentRef: payment.onchainRef,
        executor: owner.publicKey(),
      },
      prepared: preparedCall({ hash: signed.hash }),
    });

    const row = await env.action.getActionById(prepared.actionId);
    await expect(
      env.action.submitAction(row, signed.signedXdr, { expectedSigner: owner.publicKey() }),
    ).rejects.toSatisfy((error: unknown) => {
      expectAppError(error, "INVALID_SIGNATURE", 401);
      return true;
    });

    // The action is untouched and still signable.
    const after = await env.prisma.preparedAction.findUniqueOrThrow({
      where: { id: prepared.actionId },
    });
    expect(after.status).toBe("PREPARED");
    expect(after.activeKey).toBe(`payment:${payment.id}`);
    expect(mocks.sendTransaction).not.toHaveBeenCalled();
  });

  it("fails an action whose payment was rejected after it was prepared", async () => {
    const owner = Keypair.random();
    await env.prisma.user.create({ data: { address: owner.publicKey() } });
    const treasury = await seedTreasury({
      ownerAddress: owner.publicKey(),
      contractId: TEST_CONTRACT_ID,
    });
    const payment = await seedPayment({
      treasuryId: treasury.id,
      createdByAddress: owner.publicKey(),
    });
    const signed = await buildSignedTransaction(owner);

    const prepared = await env.action.prepareAction({
      kind: "PAY",
      ownerAddress: owner.publicKey(),
      treasuryId: treasury.id,
      agentId: null,
      paymentId: payment.id,
      activeKey: `payment:${payment.id}`,
      signerAddress: owner.publicKey(),
      contractId: treasury.contractId,
      method: "pay",
      args: [],
      payload: {
        paymentId: payment.id,
        recipient: payment.recipient,
        amountStroops: payment.amount,
        description: payment.description,
        paymentRef: payment.onchainRef,
        executor: owner.publicKey(),
      },
      prepared: preparedCall({ hash: signed.hash }),
    });

    await env.prisma.payment.update({
      where: { id: payment.id },
      data: { status: "REJECTED", failureReason: "Rejected by owner" },
    });

    const row = await env.action.getActionById(prepared.actionId);
    const result = await env.action.submitAction(row, signed.signedXdr, {
      expectedSigner: owner.publicKey(),
    });

    expect(result.status).toBe("FAILED");
    expect(result.error).toContain("REJECTED");
    expect(mocks.sendTransaction).not.toHaveBeenCalled();

    const paymentAfter = await env.prisma.payment.findUniqueOrThrow({ where: { id: payment.id } });
    expect(paymentAfter.status).toBe("REJECTED");
    const actionAfter = await env.prisma.preparedAction.findUniqueOrThrow({
      where: { id: prepared.actionId },
    });
    expect(actionAfter.activeKey).toBeNull();
  });

  it("reverts a submission to PREPARED when the network call throws", async () => {
    const owner = Keypair.random();
    await env.prisma.user.create({ data: { address: owner.publicKey() } });
    const treasury = await seedTreasury({
      ownerAddress: owner.publicKey(),
      contractId: TEST_CONTRACT_ID,
    });
    const payment = await seedPayment({
      treasuryId: treasury.id,
      createdByAddress: owner.publicKey(),
    });
    const signed = await buildSignedTransaction(owner);

    const prepared = await env.action.prepareAction({
      kind: "PAY",
      ownerAddress: owner.publicKey(),
      treasuryId: treasury.id,
      agentId: null,
      paymentId: payment.id,
      activeKey: `payment:${payment.id}`,
      signerAddress: owner.publicKey(),
      contractId: treasury.contractId,
      method: "pay",
      args: [],
      payload: {
        paymentId: payment.id,
        recipient: payment.recipient,
        amountStroops: payment.amount,
        description: payment.description,
        paymentRef: payment.onchainRef,
        executor: owner.publicKey(),
      },
      prepared: preparedCall({ hash: signed.hash }),
    });

    mocks.sendTransaction.mockRejectedValue(new Error("ECONNRESET"));
    const row = await env.action.getActionById(prepared.actionId);

    await expect(
      env.action.submitAction(row, signed.signedXdr, { expectedSigner: owner.publicKey() }),
    ).rejects.toSatisfy((error: unknown) => {
      expectAppError(error, "RPC_UNAVAILABLE", 503);
      return true;
    });

    const actionAfter = await env.prisma.preparedAction.findUniqueOrThrow({
      where: { id: prepared.actionId },
    });
    expect(actionAfter.status).toBe("PREPARED");
    expect(actionAfter.txHash).toBeNull();
    // The claim is still held so the owner can retry the same prepared action.
    expect(actionAfter.activeKey).toBe(`payment:${payment.id}`);
  });
});
