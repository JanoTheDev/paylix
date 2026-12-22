/**
 * Rate limiter with Redis support for multi-instance deployments.
 *
 * When REDIS_URL is set, `checkRateLimitAsync` counts in Redis
 * for distributed rate limiting. Falls back to in-memory on Redis failure.
 *
 * The synchronous `checkRateLimit` always uses the in-memory path and is kept
 * for callers that can't await.
 */

import { getRedis } from "./redis";

interface Bucket {
  count: number;
  resetAt: number;
}

const buckets = new Map<string, Bucket>();
const SWEEP_EVERY_MS = 60_000;
let nextSweep = 0;

/** Every address and key gets a bucket, so finished ones must go again. */
function sweep(now: number) {
  if (now < nextSweep) return;
  nextSweep = now + SWEEP_EVERY_MS;
  for (const [key, bucket] of buckets) {
    if (bucket.resetAt <= now) buckets.delete(key);
  }
}

export interface RateLimitResult {
  ok: boolean;
  retryAfterMs?: number;
  remaining: number;
  /** Milliseconds until the window ends and the full limit is back. */
  resetMs: number;
}

/**
 * Check whether `key` can make another request under `limit` per `windowMs`.
 * Increments the counter if allowed.
 */
export function checkRateLimit(
  key: string,
  limit: number,
  windowMs: number,
  now: number = Date.now(),
): RateLimitResult {
  sweep(now);
  const bucket = buckets.get(key);

  if (!bucket || bucket.resetAt <= now) {
    buckets.set(key, { count: 1, resetAt: now + windowMs });
    return { ok: true, remaining: limit - 1, resetMs: windowMs };
  }

  const resetMs = bucket.resetAt - now;
  if (bucket.count >= limit) {
    return { ok: false, retryAfterMs: resetMs, remaining: 0, resetMs };
  }

  bucket.count += 1;
  return { ok: true, remaining: limit - bucket.count, resetMs };
}

/**
 * Clear a key's bucket (e.g., after a successful operation that shouldn't
 * count against the limit in the traditional sense). Rarely needed — most
 * callers just let the window expire naturally.
 */
export function resetRateLimit(key: string): void {
  buckets.delete(key);
}

/**
 * Counts and sets the end of the window in one step. As two commands, a lost
 * second one left a counter that never ended and locked its owner out for good.
 */
const COUNT = `
local count = redis.call('INCR', KEYS[1])
local ttl = redis.call('PTTL', KEYS[1])
if ttl < 0 then
  redis.call('PEXPIRE', KEYS[1], ARGV[1])
  ttl = tonumber(ARGV[1])
end
return {count, ttl}`;

let fallingBack = false;

/**
 * Async rate limiter that tries Redis first (when REDIS_URL is set),
 * falling back to in-memory on any error or when Redis is unavailable.
 */
export async function checkRateLimitAsync(
  key: string,
  limit: number,
  windowMs: number,
): Promise<RateLimitResult> {
  const redis = getRedis();
  if (redis) {
    try {
      const [count, resetMs] = (await redis.eval(COUNT, 1, `rl:${key}`, windowMs)) as [
        number,
        number,
      ];
      fallingBack = false;
      return count > limit
        ? { ok: false, retryAfterMs: resetMs, remaining: 0, resetMs }
        : { ok: true, remaining: limit - count, resetMs };
    } catch (err) {
      if (!fallingBack) {
        console.error(
          "[rate-limit] Redis failed; each server process counts on its own until it is back:",
          err instanceof Error ? err.message : "unknown error",
        );
      }
      fallingBack = true;
    }
  }
  return checkRateLimit(key, limit, windowMs);
}

/**
 * For tests.
 */
export function __clearAllBuckets(): void {
  buckets.clear();
  nextSweep = 0;
}

/**
 * For tests.
 */
export function __bucketCount(): number {
  return buckets.size;
}
