import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  __bucketCount,
  __clearAllBuckets,
  checkRateLimit,
  checkRateLimitAsync,
  resetRateLimit,
} from "./rate-limit";

const redis = vi.hoisted(() => ({ client: null as null | { eval: (...args: unknown[]) => unknown } }));
vi.mock("./redis", () => ({ getRedis: () => redis.client }));

describe("checkRateLimit", () => {
  beforeEach(() => {
    __clearAllBuckets();
  });

  it("allows requests under the limit", () => {
    const r1 = checkRateLimit("ip:1", 3, 60_000, 1000);
    const r2 = checkRateLimit("ip:1", 3, 60_000, 1001);
    const r3 = checkRateLimit("ip:1", 3, 60_000, 1002);
    expect(r1.ok).toBe(true);
    expect(r2.ok).toBe(true);
    expect(r3.ok).toBe(true);
    expect(r3.remaining).toBe(0);
  });

  it("rejects requests over the limit", () => {
    checkRateLimit("ip:2", 2, 60_000, 1000);
    checkRateLimit("ip:2", 2, 60_000, 1001);
    const r3 = checkRateLimit("ip:2", 2, 60_000, 1002);
    expect(r3.ok).toBe(false);
    expect(r3.retryAfterMs).toBeGreaterThan(0);
  });

  it("resets after the window elapses", () => {
    checkRateLimit("ip:3", 1, 1000, 1000);
    const rReject = checkRateLimit("ip:3", 1, 1000, 1500);
    expect(rReject.ok).toBe(false);
    const rAccept = checkRateLimit("ip:3", 1, 1000, 2001);
    expect(rAccept.ok).toBe(true);
  });

  it("keys are independent", () => {
    checkRateLimit("ip:4a", 1, 60_000, 1000);
    const rB = checkRateLimit("ip:4b", 1, 60_000, 1001);
    expect(rB.ok).toBe(true);
  });

  it("retryAfterMs reflects remaining window", () => {
    checkRateLimit("ip:5", 1, 10_000, 1000);
    const r = checkRateLimit("ip:5", 1, 10_000, 3000);
    expect(r.ok).toBe(false);
    expect(r.retryAfterMs).toBe(8000);
  });
});

describe("resetRateLimit", () => {
  beforeEach(() => {
    __clearAllBuckets();
  });

  it("clears a key's bucket", async () => {
    checkRateLimit("ip:6", 1, 60_000, 1000);
    const rBefore = checkRateLimit("ip:6", 1, 60_000, 1001);
    expect(rBefore.ok).toBe(false);

    await resetRateLimit("ip:6");

    const rAfter = checkRateLimit("ip:6", 1, 60_000, 1002);
    expect(rAfter.ok).toBe(true);
  });
});

describe("memory", () => {
  it("forgets a bucket once its window is over", () => {
    __clearAllBuckets();
    for (let i = 0; i < 500; i++) checkRateLimit(`ip:${i}`, 5, 1000, 1000);
    expect(__bucketCount()).toBe(500);
    checkRateLimit("ip:new", 5, 1000, 70_000);
    expect(__bucketCount()).toBe(1);
  });
});

describe("checkRateLimitAsync with Redis", () => {
  afterEach(() => {
    redis.client = null;
    vi.restoreAllMocks();
  });

  it("answers from the shared count and says when the window ends", async () => {
    redis.client = { eval: async () => [3, 4500] };
    expect(await checkRateLimitAsync("k", 3, 60_000)).toEqual({ ok: true, remaining: 0, resetMs: 4500 });
    redis.client = { eval: async () => [4, 4500] };
    expect(await checkRateLimitAsync("k", 3, 60_000)).toMatchObject({ ok: false, retryAfterMs: 4500 });
  });

  it("still limits when Redis is down, and says so once", async () => {
    __clearAllBuckets();
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    redis.client = {
      eval: async () => {
        throw new Error("connection refused");
      },
    };
    const answers = [];
    for (let i = 0; i < 3; i++) answers.push((await checkRateLimitAsync("down", 2, 60_000)).ok);
    expect(answers).toEqual([true, true, false]);
    expect(log).toHaveBeenCalledTimes(1);
  });
});
