import { prisma } from "./db";
import { AppError } from "./http";

interface RateLimitRow {
  count: number | bigint;
  windowStart: number | bigint;
}

let pruneCounter = 0;

function toNumber(value: number | bigint): number {
  return typeof value === "bigint" ? Number(value) : value;
}

/**
 * Durable fixed-window rate limiter backed by the `RateLimitBucket` table.
 *
 * The increment is a single atomic SQLite upsert, so limits hold across
 * processes and restarts instead of living in one Node process's memory.
 */
export async function enforceRateLimit(
  key: string,
  limit: number,
  windowMs: number,
): Promise<void> {
  const now = Date.now();
  const windowStart = Math.floor(now / windowMs) * windowMs;

  let rows: RateLimitRow[];
  try {
    rows = await prisma.$queryRawUnsafe<RateLimitRow[]>(
      `INSERT INTO "RateLimitBucket" ("key", "windowStart", "count")
       VALUES (?, ?, 1)
       ON CONFLICT("key") DO UPDATE SET
         "count" = CASE
           WHEN "RateLimitBucket"."windowStart" = excluded."windowStart"
           THEN "RateLimitBucket"."count" + 1
           ELSE 1
         END,
         "windowStart" = excluded."windowStart"
       RETURNING "count", "windowStart"`,
      key,
      windowStart,
    );
  } catch (error) {
    console.error(
      "[kendali] rate limiter storage unavailable:",
      error instanceof Error ? error.message : "unknown error",
    );
    throw new AppError(
      503,
      "RATE_LIMIT_UNAVAILABLE",
      "The rate limiter is temporarily unavailable. Please try again in a moment.",
    );
  }

  const row = rows[0];
  const count = row ? toNumber(row.count) : 1;
  if (count > limit) {
    const retryAfterSeconds = Math.max(1, Math.ceil((windowStart + windowMs - now) / 1000));
    throw new AppError(429, "RATE_LIMITED", "Too many requests. Please wait and try again.", {
      retryAfterSeconds,
    });
  }

  pruneCounter += 1;
  if (pruneCounter >= 200) {
    pruneCounter = 0;
    try {
      await prisma.rateLimitBucket.deleteMany({
        where: { windowStart: { lt: BigInt(now - windowMs * 2) } },
      });
    } catch {
      // Pruning is best-effort; never fail a request because of it.
    }
  }
}

/** Clears every rate-limit bucket. Intended for tests and operator tooling. */
export async function resetRateLimits(): Promise<void> {
  await prisma.rateLimitBucket.deleteMany({});
}
