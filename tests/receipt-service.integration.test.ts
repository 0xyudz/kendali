import { randomBytes } from "node:crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { AppError } from "@/server/http";
import { bootTestEnv, type TestEnv } from "./helpers/harness";
import {
  TEST_OWNER,
  TEST_RECIPIENT,
  seedTreasury,
} from "./helpers/test-db";

const mocks = vi.hoisted(() => ({
  getTransaction: vi.fn(),
  horizonTransaction: vi.fn(),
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
    getHorizonServer: () => ({
      transactions: () => ({ transaction: () => ({ call: mocks.horizonTransaction }) }),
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

function expectAppError(error: unknown, code: string, status: number): void {
  expect(error).toBeInstanceOf(AppError);
  const appError = error as AppError;
  expect(appError.code).toBe(code);
  expect(appError.status).toBe(status);
}

async function seedReceipt(options: { treasuryId: string; txHash?: string; status?: string } = {
  treasuryId: "",
}) {
  return env.prisma.receipt.create({
    data: {
      treasuryId: options.treasuryId,
      txHash: options.txHash ?? randomBytes(32).toString("hex"),
      ledger: 1234,
      sender: "CTREASURY",
      recipient: TEST_RECIPIENT,
      amount: "100000000",
      assetCode: "XLM",
      memo: "Design work",
      status: options.status ?? "CONFIRMED",
      metadata: JSON.stringify({ kind: "PAYMENT", description: "Design work" }),
    },
  });
}

beforeAll(async () => {
  env = await bootTestEnv("receipt");
}, 60_000);

beforeEach(async () => {
  vi.clearAllMocks();
  await env.resetData();
  mocks.getTransaction.mockResolvedValue({ status: "NOT_FOUND" });
  mocks.horizonTransaction.mockRejectedValue({ response: { status: 404 } });
});

afterAll(async () => {
  await env.db.cleanup();
});

describe("receipt sharing", () => {
  it("creates one stable share token and revokes it on unshare", async () => {
    const treasury = await seedTreasury();
    const receipt = await seedReceipt({ treasuryId: treasury.id });

    const first = await env.receipt.shareReceipt(TEST_OWNER, receipt.id);
    expect(first.path).toBe(`/r/${first.shareToken}`);
    expect(first.shareToken).toMatch(/^[A-Za-z0-9_-]{16,64}$/);

    // Sharing again must not rotate the token, so existing links keep working.
    const second = await env.receipt.shareReceipt(TEST_OWNER, receipt.id);
    expect(second.shareToken).toBe(first.shareToken);

    const publicView = await env.receipt.getPublicReceipt(first.shareToken);
    expect(publicView).not.toBeNull();
    expect(publicView?.recipient).toBe(TEST_RECIPIENT);
    expect(publicView?.kind).toBe("PAYMENT");
    // The public view must never leak internal identifiers or share token.
    expect(publicView).not.toHaveProperty("id");
    expect(publicView).not.toHaveProperty("shareToken");

    await env.receipt.unshareReceipt(TEST_OWNER, receipt.id);
    expect(await env.receipt.getPublicReceipt(first.shareToken)).toBeNull();
  });

  it("refuses to share a receipt owned by another account", async () => {
    const treasury = await seedTreasury();
    const receipt = await seedReceipt({ treasuryId: treasury.id });
    const other = "G" + "A".repeat(55);

    await expect(env.receipt.shareReceipt(other, receipt.id)).rejects.toSatisfy(
      (error: unknown) => {
        expectAppError(error, "TREASURY_NOT_FOUND", 404);
        return true;
      },
    );
  });
});

describe("public receipt lookup", () => {
  it("rejects tokens that are too short or contain invalid characters", async () => {
    const treasury = await seedTreasury();
    const receipt = await seedReceipt({ treasuryId: treasury.id });
    const { shareToken } = await env.receipt.shareReceipt(TEST_OWNER, receipt.id);

    expect(await env.receipt.getPublicReceipt("short")).toBeNull();
    expect(await env.receipt.getPublicReceipt(`${shareToken}!`)).toBeNull();
    expect(await env.receipt.getPublicReceipt("../" + shareToken)).toBeNull();
    expect(await env.receipt.getPublicReceipt("A".repeat(65))).toBeNull();
    // The valid token still resolves.
    expect(await env.receipt.getPublicReceipt(shareToken)).not.toBeNull();
  });

  it("returns null for an unknown but well-formed token", async () => {
    expect(await env.receipt.getPublicReceipt("a".repeat(32))).toBeNull();
  });
});

describe("receipt verification", () => {
  it("confirms through RPC and persists the verification time", async () => {
    const treasury = await seedTreasury();
    const receipt = await seedReceipt({ treasuryId: treasury.id });
    mocks.getTransaction.mockResolvedValue({ status: "SUCCESS", ledger: 9999 });

    const result = await env.receipt.verifyReceipt(TEST_OWNER, receipt.id);
    expect(result.verified).toBe(true);
    expect(result.status).toBe("SUCCESS");
    expect(result.source).toBe("rpc");
    expect(result.ledger).toBe(9999);
    expect(result.verifiedAt).not.toBeNull();

    const row = await env.prisma.receipt.findUniqueOrThrow({ where: { id: receipt.id } });
    expect(row.status).toBe("CONFIRMED");
    expect(row.verifiedAt).not.toBeNull();
    expect(row.ledger).toBe(1234);
  });

  it("persists a FAILED status when the network reports the transaction failed", async () => {
    const treasury = await seedTreasury();
    const receipt = await seedReceipt({ treasuryId: treasury.id });
    mocks.getTransaction.mockResolvedValue({ status: "FAILED" });

    const result = await env.receipt.verifyReceipt(TEST_OWNER, receipt.id);
    expect(result.verified).toBe(false);
    expect(result.status).toBe("FAILED");
    expect(result.source).toBe("rpc");
    expect(result.verifiedAt).toBeNull();
    expect(result.message).toContain("failed");

    const row = await env.prisma.receipt.findUniqueOrThrow({ where: { id: receipt.id } });
    expect(row.status).toBe("FAILED");
    expect(row.verifiedAt).toBeNull();
  });

  it("falls back to Horizon when RPC no longer retains the transaction", async () => {
    const treasury = await seedTreasury();
    const receipt = await seedReceipt({ treasuryId: treasury.id });
    mocks.getTransaction.mockResolvedValue({ status: "NOT_FOUND" });
    mocks.horizonTransaction.mockResolvedValue({ successful: true, ledger_attr: 4321 });

    const result = await env.receipt.verifyReceipt(TEST_OWNER, receipt.id);
    expect(result.verified).toBe(true);
    expect(result.source).toBe("horizon");
    expect(result.ledger).toBe(4321);
  });

  it("persists a FAILED status reported by Horizon", async () => {
    const treasury = await seedTreasury();
    const receipt = await seedReceipt({ treasuryId: treasury.id });
    mocks.getTransaction.mockResolvedValue({ status: "NOT_FOUND" });
    mocks.horizonTransaction.mockResolvedValue({ successful: false, ledger_attr: 4321 });

    const result = await env.receipt.verifyReceipt(TEST_OWNER, receipt.id);
    expect(result.verified).toBe(false);
    expect(result.status).toBe("FAILED");
    expect(result.source).toBe("horizon");
    expect(result.verifiedAt).toBeNull();

    const row = await env.prisma.receipt.findUniqueOrThrow({ where: { id: receipt.id } });
    expect(row.status).toBe("FAILED");
  });

  it("reports NOT_FOUND without changing the record when neither source knows the hash", async () => {
    const treasury = await seedTreasury();
    const receipt = await seedReceipt({ treasuryId: treasury.id });

    const result = await env.receipt.verifyReceipt(TEST_OWNER, receipt.id);
    expect(result.verified).toBe(false);
    expect(result.status).toBe("NOT_FOUND");
    expect(result.source).toBeNull();

    const row = await env.prisma.receipt.findUniqueOrThrow({ where: { id: receipt.id } });
    expect(row.status).toBe("CONFIRMED");
    expect(row.verifiedAt).toBeNull();
  });

  it("surfaces RPC outages as a 503 instead of a fake result", async () => {
    const treasury = await seedTreasury();
    const receipt = await seedReceipt({ treasuryId: treasury.id });
    mocks.getTransaction.mockRejectedValue(new Error("connect ECONNREFUSED"));

    await expect(env.receipt.verifyReceipt(TEST_OWNER, receipt.id)).rejects.toSatisfy(
      (error: unknown) => {
        expectAppError(error, "RPC_UNAVAILABLE", 503);
        return true;
      },
    );
  });

  it("surfaces a Horizon outage as a 503 rather than NOT_FOUND", async () => {
    const treasury = await seedTreasury();
    const receipt = await seedReceipt({ treasuryId: treasury.id });
    mocks.horizonTransaction.mockRejectedValue({ response: { status: 503 } });

    await expect(env.receipt.verifyReceipt(TEST_OWNER, receipt.id)).rejects.toSatisfy(
      (error: unknown) => {
        expectAppError(error, "HORIZON_UNAVAILABLE", 503);
        return true;
      },
    );
  });
});
