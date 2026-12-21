import { PrismaClient } from "@prisma/client";

const globalForPrisma = globalThis as unknown as {
  prisma?: PrismaClient;
  sqlitePragmas?: Promise<void>;
};

/**
 * SQLite serialises writers. Prisma's `socket_timeout` maps to SQLite's
 * `busy_timeout` (milliseconds) so a concurrent write waits for the lock
 * instead of failing with SQLITE_BUSY. Everything else in the URL is kept.
 */
function withSqliteBusyTimeout(url: string | undefined): string | undefined {
  if (!url || !url.startsWith("file:")) return undefined;
  if (/([?&])socket_timeout=/.test(url)) return url;
  return `${url}${url.includes("?") ? "&" : "?"}socket_timeout=10`;
}

function createPrismaClient(): PrismaClient {
  const url = withSqliteBusyTimeout(process.env.DATABASE_URL);
  return new PrismaClient({
    log: process.env.NODE_ENV === "development" ? ["warn", "error"] : ["error"],
    ...(url ? { datasources: { db: { url } } } : {}),
  });
}

export const prisma = globalForPrisma.prisma ?? createPrismaClient();

if (process.env.NODE_ENV !== "production") {
  globalForPrisma.prisma = prisma;
}

/**
 * Enables WAL once per process so readers never block the writer. WAL is
 * persistent in the database file, so this is a no-op after the first run.
 * Skipped under Vitest where no database is guaranteed to exist.
 */
export function ensureSqliteJournalMode(): Promise<void> {
  if (process.env.VITEST || process.env.NODE_ENV === "test") return Promise.resolve();
  if (!globalForPrisma.sqlitePragmas) {
    globalForPrisma.sqlitePragmas = prisma
      .$queryRawUnsafe("PRAGMA journal_mode=WAL")
      .then(() => undefined)
      .catch((error) => {
        console.error("[kendali] could not enable SQLite WAL mode:", error);
      });
  }
  return globalForPrisma.sqlitePragmas;
}
