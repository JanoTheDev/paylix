import { describe, it, expect, vi, beforeEach } from "vitest";
import { processWindow, type ProcessWindowDeps } from "../process-window";

type TestLog = { id: string; block: bigint };

function makeDeps(overrides: Partial<ProcessWindowDeps<TestLog>> = {}) {
  const cursorWrites: bigint[] = [];
  const handled: string[] = [];

  const deps: ProcessWindowDeps<TestLog> = {
    key: "test_cursor",
    chunkSize: 10n,
    delayMs: 0,
    isStopped: () => false,
    getEvents: async () => [],
    apply: async (log) => {
      handled.push(log.id);
    },
    describe: (log) => log.id,
    setLastBlock: async (block) => {
      cursorWrites.push(block);
    },
    // Keep the retry backoff instant in tests.
    sleepFn: async () => {},
    ...overrides,
  };

  return { deps, cursorWrites, handled };
}

describe("processWindow cursor advancement", () => {
  beforeEach(() => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    vi.spyOn(console, "warn").mockImplementation(() => {});
  });

  it("advances the cursor chunk by chunk when everything succeeds", async () => {
    const { deps, cursorWrites, handled } = makeDeps({
      getEvents: async (from) => [{ id: `log-${from}`, block: from }],
    });

    const result = await processWindow(deps, 1n, 30n);

    expect(cursorWrites).toEqual([10n, 20n, 30n]);
    expect(handled).toEqual(["log-1", "log-11", "log-21"]);
    expect(result).toMatchObject({ events: 3, lastProcessed: 30n, aborted: false });
  });

  it("does NOT advance past a chunk it could not read", async () => {
    // The poisoned-chunk case: a transient RPC error used to advance the cursor
    // and skip the block range forever.
    const getEvents = vi.fn(async (from: bigint) => {
      if (from === 11n) throw new Error("connection reset");
      return [{ id: `log-${from}`, block: from }];
    });
    const { deps, cursorWrites } = makeDeps({ getEvents });

    const result = await processWindow(deps, 1n, 30n);

    expect(cursorWrites).toEqual([10n]); // never 20n or 30n
    expect(result.aborted).toBe(true);
    expect(result.lastProcessed).toBe(10n);
  });

  it("retries a failing chunk before giving up", async () => {
    let calls = 0;
    const getEvents = vi.fn(async (from: bigint) => {
      calls++;
      if (from === 1n && calls < 3) throw new Error("502");
      return [];
    });
    const { deps, cursorWrites } = makeDeps({ getEvents });

    const result = await processWindow(deps, 1n, 10n);

    expect(calls).toBe(3);
    expect(cursorWrites).toEqual([10n]);
    expect(result.aborted).toBe(false);
  });

  it("stops without advancing when an event was neither recorded nor kept", async () => {
    // The event then exists only on the chain, so the range must be read again.
    const { deps, cursorWrites } = makeDeps({
      getEvents: async (from) => (from === 1n ? [{ id: "boom", block: 1n }] : []),
      apply: async () => {
        throw new Error("db down");
      },
    });

    const result = await processWindow(deps, 1n, 20n);

    expect(cursorWrites).toEqual([]);
    expect(result.aborted).toBe(true);
    expect(result.lastProcessed).toBe(0n);
  });

  it("does not wait after the last chunk", async () => {
    const sleepFn = vi.fn(async () => {});
    const { deps } = makeDeps({ delayMs: 250, sleepFn });
    await processWindow(deps, 1n, 20n);
    expect(sleepFn).toHaveBeenCalledTimes(1);
  });

  it("stops cleanly when shutdown is requested mid-window", async () => {
    let stopped = false;
    const { deps, cursorWrites } = makeDeps({
      isStopped: () => stopped,
      getEvents: async (from) => {
        if (from === 11n) stopped = true;
        return [];
      },
    });

    const result = await processWindow(deps, 1n, 30n);

    expect(cursorWrites).toEqual([10n, 20n]);
    expect(result.aborted).toBe(false);
  });

  it("reads a range that is refused for its size in smaller pieces", async () => {
    const getEvents = vi.fn(async (from: bigint, to: bigint) => {
      if (to - from >= 5n) throw new Error("query exceeded limit of 10000 results");
      return [{ id: `log-${from}`, block: from }];
    });
    const { deps, cursorWrites } = makeDeps({ getEvents });
    const result = await processWindow(deps, 1n, 20n);
    expect(result).toMatchObject({ aborted: false, lastProcessed: 20n });
    expect(cursorWrites).toEqual([5n, 10n, 15n, 20n]);
  });

  it("tries a rate-limited range once per size (backoff already happened upstream)", async () => {
    const getEvents = vi.fn(async () => {
      throw new Error("429 Too Many Requests");
    });
    const { deps, cursorWrites } = makeDeps({ getEvents });

    const result = await processWindow(deps, 1n, 10n);

    expect(getEvents).toHaveBeenCalledTimes(4); // 10, 5, 2 and 1 blocks
    expect(cursorWrites).toEqual([]);
    expect(result.aborted).toBe(true);
  });
});
