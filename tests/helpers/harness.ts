import { createTestDatabase, type TestDatabase } from "./test-db";

/**
 * Creates a throwaway SQLite database first, then loads the server modules so
 * that `db.ts` builds its Prisma client against that database. Module imports
 * must stay dynamic for that ordering to hold.
 */
export interface TestEnv {
  db: TestDatabase;
  prisma: typeof import("@/server/db").prisma;
  action: typeof import("@/server/services/action-service");
  payment: typeof import("@/server/services/payment-service");
  receipt: typeof import("@/server/services/receipt-service");
  agent: typeof import("@/server/services/agent-service");
  allocation: typeof import("@/server/services/allocation-service");
  treasury: typeof import("@/server/services/treasury-service");
  rateLimit: typeof import("@/server/rate-limit");
  resetData: () => Promise<void>;
}

export async function bootTestEnv(name: string): Promise<TestEnv> {
  const db = createTestDatabase(name);
  const [dbModule, action, payment, receipt, agent, allocation, treasury, rateLimit] =
    await Promise.all([
      import("@/server/db"),
      import("@/server/services/action-service"),
      import("@/server/services/payment-service"),
      import("@/server/services/receipt-service"),
      import("@/server/services/agent-service"),
      import("@/server/services/allocation-service"),
      import("@/server/services/treasury-service"),
      import("@/server/rate-limit"),
    ]);

  const prisma = dbModule.prisma;
  return {
    db,
    prisma,
    action,
    payment,
    receipt,
    agent,
    allocation,
    treasury,
    rateLimit,
    async resetData() {
      await prisma.receipt.deleteMany({});
      await prisma.payment.deleteMany({});
      await prisma.activity.deleteMany({});
      await prisma.allocationRun.deleteMany({});
      await prisma.allocationRuleSet.deleteMany({});
      await prisma.agent.deleteMany({});
      await prisma.preparedAction.deleteMany({});
      await prisma.policyVersion.deleteMany({});
      await prisma.treasury.deleteMany({});
      await prisma.authChallenge.deleteMany({});
      await prisma.rateLimitBucket.deleteMany({});
      await prisma.user.deleteMany({});
    },
  };
}
