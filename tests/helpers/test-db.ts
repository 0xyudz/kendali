import { randomBytes } from "node:crypto";
import { readFileSync, rmSync } from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { StrKey } from "@stellar/stellar-sdk";
import type { Agent, Payment, Treasury } from "@prisma/client";
import { resetConfigCache } from "@/server/config";
import type { OnchainPolicy } from "@/server/stellar/reads";

const MIGRATIONS = [
  "prisma/migrations/20261221042157_init/migration.sql",
  "prisma/migrations/20261221190000_harden_actions_sessions_ratelimits/migration.sql",
  "prisma/migrations/20261222120000_store_action_effect_result/migration.sql",
];

export const TEST_FACTORY_ID = StrKey.encodeContract(Buffer.alloc(32, 7));
export const TEST_OWNER = StrKey.encodeEd25519PublicKey(Buffer.alloc(32, 11));
export const TEST_RECIPIENT = StrKey.encodeEd25519PublicKey(Buffer.alloc(32, 22));
export const TEST_RECIPIENT_2 = StrKey.encodeEd25519PublicKey(Buffer.alloc(32, 33));
export const TEST_AGENT_ADDRESS = StrKey.encodeEd25519PublicKey(Buffer.alloc(32, 44));
export const TEST_CONTRACT_ID = StrKey.encodeContract(Buffer.alloc(32, 55));
export const TEST_ASSET_CONTRACT_ID = StrKey.encodeContract(Buffer.alloc(32, 77));
export const TEST_USDC_ISSUER = StrKey.encodeEd25519PublicKey(Buffer.alloc(32, 66));

export interface TestDatabase {
  /** `file:` URL pointing at the freshly migrated SQLite file. */
  url: string;
  cleanup: () => Promise<void>;
}

/**
 * Creates a throwaway SQLite database with every committed migration applied
 * and points the app's environment at it. Prisma resolves `file:./x.db`
 * relative to the `prisma/` directory, so the file lives there.
 *
 * Import application services dynamically after calling this, so `db.ts`
 * creates its Prisma client against the throwaway database.
 */
export function createTestDatabase(name: string): TestDatabase {
  const file = `kendali-test-${name}-${process.pid}.db`;
  const absolute = path.resolve(process.cwd(), "prisma", file);
  const suffixes = ["", "-journal", "-wal", "-shm"];
  for (const suffix of suffixes) rmSync(absolute + suffix, { force: true });

  const db = new DatabaseSync(absolute);
  for (const migration of MIGRATIONS) {
    db.exec(readFileSync(path.resolve(process.cwd(), migration), "utf8"));
  }
  db.close();

  process.env.DATABASE_URL = `file:./${file}?socket_timeout=10`;
  process.env.APP_URL = "http://localhost:3000";
  process.env.SESSION_SECRET = "s".repeat(48);
  process.env.STELLAR_NETWORK = "testnet";
  process.env.KENDALI_FACTORY_CONTRACT_ID = TEST_FACTORY_ID;
  delete process.env.STELLAR_RPC_URL;
  delete process.env.STELLAR_HORIZON_URL;
  delete process.env.STELLAR_NETWORK_PASSPHRASE;
  delete process.env.STELLAR_EXPLORER_BASE;
  delete process.env.USDC_ISSUER;
  delete process.env.OPENROUTER_API_KEY;
  delete process.env.TRUST_PROXY;
  delete process.env.AI_RATE_LIMIT_PER_HOUR;
  delete process.env.AGENT_RATE_LIMIT_PER_MINUTE;
  resetConfigCache();

  // A Prisma client from a previous test file in the same worker would still
  // point at that file's database; drop it so `db.ts` builds a fresh one.
  (globalThis as { prisma?: unknown }).prisma = undefined;

  return {
    url: process.env.DATABASE_URL,
    async cleanup() {
      try {
        const { prisma } = await import("@/server/db");
        await prisma.$disconnect();
      } catch {
        // Nothing to disconnect if the test failed before the client existed.
      }
      (globalThis as { prisma?: unknown }).prisma = undefined;
      for (const suffix of suffixes) rmSync(absolute + suffix, { force: true });
    },
  };
}

/** Seeds a user + treasury owned by `ownerAddress` with policy version 1. */
export async function seedTreasury(options: {
  ownerAddress?: string;
  contractId?: string;
  assetCode?: string;
} = {}): Promise<Treasury> {
  const { prisma } = await import("@/server/db");
  const ownerAddress = options.ownerAddress ?? TEST_OWNER;
  const contractId = options.contractId ?? TEST_CONTRACT_ID;
  const assetCode = options.assetCode ?? "XLM";

  await prisma.user.upsert({
    where: { address: ownerAddress },
    create: { address: ownerAddress },
    update: {},
  });

  const treasury = await prisma.treasury.create({
    data: {
      ownerAddress,
      contractId,
      assetCode,
      assetIssuer: assetCode === "XLM" ? null : TEST_USDC_ISSUER,
      assetContractId: TEST_ASSET_CONTRACT_ID,
      network: "testnet",
    },
  });

  await prisma.policyVersion.create({
    data: {
      treasuryId: treasury.id,
      version: 1,
      perTxLimit: "1000000000",
      dailyLimit: "5000000000",
      approvalThreshold: "2500000000",
      startHour: 0,
      endHour: 24,
      allowedRecipients: "[]",
      active: true,
      paused: false,
      createdBy: ownerAddress,
    },
  });

  return treasury;
}

/** Seeds a payment proposal with sane defaults for service tests. */
export async function seedPayment(options: {
  treasuryId: string;
  status?: string;
  source?: string;
  recipient?: string;
  /** Amount in stroops. */
  amount?: string;
  description?: string;
  onchainRef?: string;
  agentId?: string | null;
  createdByAddress?: string;
  expiresAt?: Date | null;
  idempotencyKey?: string | null;
}): Promise<Payment> {
  const { prisma } = await import("@/server/db");
  return prisma.payment.create({
    data: {
      treasuryId: options.treasuryId,
      onchainRef: options.onchainRef ?? randomBytes(32).toString("hex"),
      recipient: options.recipient ?? TEST_RECIPIENT,
      amount: options.amount ?? "100000000",
      assetCode: "XLM",
      description: options.description ?? "Invoice 1042",
      status: options.status ?? "APPROVED",
      source: options.source ?? "OWNER",
      createdByAddress: options.createdByAddress ?? TEST_OWNER,
      agentId: options.agentId ?? null,
      idempotencyKey: options.idempotencyKey ?? null,
      expiresAt:
        options.expiresAt === undefined
          ? new Date(Date.now() + 24 * 60 * 60 * 1000)
          : options.expiresAt,
    },
  });
}

/** Seeds a registered agent row. */
export async function seedAgent(options: {
  treasuryId: string;
  name?: string;
  stellarAddress?: string;
  apiKeyHash: string;
  status?: string;
  perTxLimit?: string;
  dailyLimit?: string;
  canExecute?: boolean;
}): Promise<Agent> {
  const { prisma } = await import("@/server/db");
  return prisma.agent.create({
    data: {
      treasuryId: options.treasuryId,
      name: options.name ?? "Treasury bot",
      stellarAddress: options.stellarAddress ?? TEST_AGENT_ADDRESS,
      apiKeyHash: options.apiKeyHash,
      status: options.status ?? "ACTIVE",
      perTxLimit: options.perTxLimit ?? "500000000",
      dailyLimit: options.dailyLimit ?? "1000000000",
      canExecute: options.canExecute ?? true,
    },
  });
}

/** A permissive on-chain policy used by mocked chain reads. */
export function allowedPolicy(overrides: Partial<OnchainPolicy> = {}): OnchainPolicy {
  return {
    perTxLimit: 1_000_000_000n,
    dailyLimit: 5_000_000_000n,
    approvalThreshold: 2_500_000_000n,
    startHour: 0,
    endHour: 24,
    allowedRecipients: [],
    active: true,
    ...overrides,
  };
}
