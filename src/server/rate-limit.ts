import { AppError } from "./http";

interface Bucket {
  hits: number[];
}

const buckets = new Map<string, Bucket>();

/**
 * In-process fixed-window rate limiter. Suitable for Kendali's single-node
 * deployment; replace with a shared store when running multiple instances.
 */
export function enforceRateLimit(key: string, limit: number, windowMs: number): void {
  const now = Date.now();
  const windowStart = now - windowMs;

  if (buckets.size > 5000) {
    for (const [bucketKey, bucket] of buckets) {
      if (bucket.hits.every((hit) => hit <= windowStart)) {
        buckets.delete(bucketKey);
      }
    }
  }

  const bucket = buckets.get(key) ?? { hits: [] };
  bucket.hits = bucket.hits.filter((hit) => hit > windowStart);
  if (bucket.hits.length >= limit) {
    const oldest = bucket.hits[0] ?? now;
    const retryAfterSeconds = Math.max(1, Math.ceil((oldest + windowMs - now) / 1000));
    buckets.set(key, bucket);
    throw new AppError(429, "RATE_LIMITED", "Too many requests. Please wait and try again.", {
      retryAfterSeconds,
    });
  }
  bucket.hits.push(now);
  buckets.set(key, bucket);
}

export function resetRateLimits(): void {
  buckets.clear();
}
