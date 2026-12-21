import { randomBytes } from "node:crypto";
import { NextRequest } from "next/server";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { AppError } from "@/server/http";
import { bootTestEnv, type TestEnv } from "./helpers/harness";
import {
  TEST_AGENT_ADDRESS,
  TEST_OWNER,
  TEST_RECIPIENT,
  allowedPolicy,
  seedAgent,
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

function bearer(key: string): NextRequest {
  return new NextRequest("http://localhost:3000/api/agent/me", {
    headers: { authorization: `Bearer ${key}` },
  });
}

beforeAll(async () => {
  env = await bootTestEnv("agent");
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
  mocks.getTransaction.mockResolvedValue({ status: "NOT_FOUND" });
});

afterAll(async () => {
  await env.db.cleanup();
});

describe("agent registration and key rotation", () => {
  it("stores only a hash of the API key", async () => {
    await seedTreasury();
    const { agent, apiKey } = await env.agent.registerAgent(TEST_OWNER, {
      name: "Treasury bot",
      stellarAddress: TEST_AGENT_ADDRESS,
      perTxLimit: "50",
      dailyLimit: "100",
      canExecute: true,
    });

    expect(agent.status).toBe("PENDING");
    expect(apiKey.startsWith("kd_")).toBe(true);
    const row = await env.prisma.agent.findUniqueOrThrow({ where: { id: agent.id } });
    expect(row.apiKeyHash).toBe(env.agent.hashApiKey(apiKey));
    expect(row.apiKeyHash).not.toContain(apiKey);
  });

  it("rejects the owner's own address as an agent", async () => {
    await seedTreasury();
    await expect(
      env.agent.registerAgent(TEST_OWNER, {
        name: "Self",
        stellarAddress: TEST_OWNER,
        perTxLimit: "50",
        dailyLimit: "100",
        canExecute: true,
      }),
    ).rejects.toSatisfy((error: unknown) => {
      expect(error).toMatchObject({ code: "AGENT_ADDRESS_INVALID" });
      return true;
    });
  });

  it("rotates the key and invalidates the previous one immediately", async () => {
    const treasury = await seedTreasury();
    const registered = await env.agent.registerAgent(TEST_OWNER, {
      name: "Treasury bot",
      stellarAddress: TEST_AGENT_ADDRESS,
      perTxLimit: "50",
      dailyLimit: "100",
      canExecute: true,
    });
    await env.prisma.agent.update({
      where: { id: registered.agent.id },
      data: { status: "ACTIVE" },
    });

    const oldKey = registered.apiKey;
    await expect(env.agent.authenticateAgentRequest(bearer(oldKey))).resolves.toMatchObject({
      agent: { id: registered.agent.id },
    });

    const rotated = await env.agent.rotateAgentKey(TEST_OWNER, registered.agent.id);
    expect(rotated.apiKey).not.toBe(oldKey);
    expect(rotated.agent.id).toBe(registered.agent.id);

    await expect(env.agent.authenticateAgentRequest(bearer(oldKey))).rejects.toSatisfy(
      (error: unknown) => {
        expectAppError(error, "AGENT_AUTH_INVALID", 401);
        return true;
      },
    );
    await expect(
      env.agent.authenticateAgentRequest(bearer(rotated.apiKey)),
    ).resolves.toMatchObject({ agent: { id: registered.agent.id } });

    const row = await env.prisma.agent.findUniqueOrThrow({ where: { id: registered.agent.id } });
    expect(row.apiKeyHash).toBe(env.agent.hashApiKey(rotated.apiKey));
  });

  it("refuses to rotate the key of a revoked agent", async () => {
    const treasury = await seedTreasury();
    const agent = await seedAgent({
      treasuryId: treasury.id,
      apiKeyHash: env.agent.hashApiKey(`kd_${randomBytes(32).toString("hex")}`),
      status: "REVOKED",
    });

    await expect(env.agent.rotateAgentKey(TEST_OWNER, agent.id)).rejects.toSatisfy(
      (error: unknown) => {
        expectAppError(error, "AGENT_REVOKED", 409);
        return true;
      },
    );
  });
});

describe("agent authentication", () => {
  it("requires a bearer key in the expected format", async () => {
    await expect(
      env.agent.authenticateAgentRequest(
        new NextRequest("http://localhost:3000/api/agent/me"),
      ),
    ).rejects.toSatisfy((error: unknown) => {
      expectAppError(error, "AGENT_AUTH_REQUIRED", 401);
      return true;
    });

    await expect(env.agent.authenticateAgentRequest(bearer("not-a-key"))).rejects.toSatisfy(
      (error: unknown) => {
        expectAppError(error, "AGENT_AUTH_INVALID", 401);
        return true;
      },
    );
  });

  it("gates on agent status", async () => {
    const treasury = await seedTreasury();
    const rawKey = `kd_${randomBytes(32).toString("hex")}`;
    const agent = await seedAgent({
      treasuryId: treasury.id,
      apiKeyHash: env.agent.hashApiKey(rawKey),
      status: "PENDING",
    });

    await expect(env.agent.authenticateAgentRequest(bearer(rawKey))).rejects.toSatisfy(
      (error: unknown) => {
        expectAppError(error, "AGENT_NOT_ACTIVE", 403);
        return true;
      },
    );

    await env.prisma.agent.update({ where: { id: agent.id }, data: { status: "PAUSED" } });
    await expect(env.agent.authenticateAgentRequest(bearer(rawKey))).rejects.toSatisfy(
      (error: unknown) => {
        expectAppError(error, "AGENT_PAUSED", 403);
        return true;
      },
    );

    await env.prisma.agent.update({ where: { id: agent.id }, data: { status: "REVOKED" } });
    await expect(env.agent.authenticateAgentRequest(bearer(rawKey))).rejects.toSatisfy(
      (error: unknown) => {
        expectAppError(error, "AGENT_REVOKED", 403);
        return true;
      },
    );
  });

  it("rate limits agent requests through the durable bucket table", async () => {
    const treasury = await seedTreasury();
    const rawKey = `kd_${randomBytes(32).toString("hex")}`;
    await seedAgent({
      treasuryId: treasury.id,
      apiKeyHash: env.agent.hashApiKey(rawKey),
      status: "ACTIVE",
    });
    // Default limit is 30 per minute; lower it through the env-driven config.
    process.env.AGENT_RATE_LIMIT_PER_MINUTE = "2";
    const { resetConfigCache } = await import("@/server/config");
    resetConfigCache();

    try {
      await env.agent.authenticateAgentRequest(bearer(rawKey));
      await env.agent.authenticateAgentRequest(bearer(rawKey));
      await expect(env.agent.authenticateAgentRequest(bearer(rawKey))).rejects.toSatisfy(
        (error: unknown) => {
          expectAppError(error, "RATE_LIMITED", 429);
          return true;
        },
      );
      const buckets = await env.prisma.rateLimitBucket.count();
      expect(buckets).toBe(1);
    } finally {
      delete process.env.AGENT_RATE_LIMIT_PER_MINUTE;
      resetConfigCache();
    }
  });
});

describe("agent proposals", () => {
  it("creates an APPROVED proposal inside the mandate and replays idempotently", async () => {
    const treasury = await seedTreasury();
    const agent = await seedAgent({
      treasuryId: treasury.id,
      apiKeyHash: env.agent.hashApiKey(`kd_${randomBytes(32).toString("hex")}`),
      status: "ACTIVE",
    });

    const input = {
      recipient: TEST_RECIPIENT,
      amount: "10",
      description: "API usage fee",
      idempotencyKey: "agent-inv-1",
    };
    const first = await env.payment.createAgentProposal(agent, treasury, input);
    expect(first.payment.source).toBe("AGENT");
    expect(first.payment.status).toBe("APPROVED");
    expect(first.payment.policySnapshot?.agentCanSelfExecute).toBe(true);

    const second = await env.payment.createAgentProposal(agent, treasury, input);
    expect(second.idempotent).toBe(true);
    expect(second.payment.id).toBe(first.payment.id);
    expect(await env.prisma.payment.count()).toBe(1);
  });

  it("marks a proposal PENDING_APPROVAL when the agent cannot execute it", async () => {
    const treasury = await seedTreasury();
    const agent = await seedAgent({
      treasuryId: treasury.id,
      apiKeyHash: env.agent.hashApiKey(`kd_${randomBytes(32).toString("hex")}`),
      status: "ACTIVE",
      canExecute: false,
    });
    mocks.readAgentState.mockResolvedValue({
      permission: {
        perTxLimit: 500_000_000n,
        dailyLimit: 1_000_000_000n,
        canExecute: false,
        active: true,
      },
      spentToday: 0n,
    });

    const { payment } = await env.payment.createAgentProposal(agent, treasury, {
      recipient: TEST_RECIPIENT,
      amount: "10",
      description: "API usage fee",
    });
    expect(payment.status).toBe("PENDING_APPROVAL");
    expect(payment.policySnapshot?.agentCanSelfExecute).toBe(false);
    expect(payment.policySnapshot?.agentViolations?.[0]?.code).toBe("AGENT_EXECUTION_DISABLED");
  });

  it("refuses to prepare agent execution for a proposal awaiting owner approval", async () => {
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
      status: "PENDING_APPROVAL",
      createdByAddress: agent.stellarAddress,
    });

    await expect(
      env.payment.prepareAgentPaymentExecution(agent, treasury, payment.id),
    ).rejects.toSatisfy((error: unknown) => {
      expectAppError(error, "OWNER_APPROVAL_REQUIRED", 409);
      return true;
    });
    expect(await env.prisma.preparedAction.count()).toBe(0);
  });

  it("prepares agent execution with an agent-scoped claim and signer", async () => {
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
    mocks.prepareContractCall.mockResolvedValue({
      xdr: "AAAA-agent-xdr",
      hash: randomBytes(32).toString("hex"),
      expiresAt: new Date(Date.now() + 300_000),
      fee: "100",
    });

    const prepared = await env.payment.prepareAgentPaymentExecution(agent, treasury, payment.id);
    expect(prepared.kind).toBe("PAY");
    expect(mocks.prepareContractCall).toHaveBeenCalledWith(
      expect.objectContaining({ sourceAddress: agent.stellarAddress, method: "pay" }),
    );

    const action = await env.prisma.preparedAction.findUniqueOrThrow({
      where: { id: prepared.actionId },
    });
    expect(action.agentId).toBe(agent.id);
    expect(action.activeKey).toBe(`payment:${payment.id}`);
  });
});
