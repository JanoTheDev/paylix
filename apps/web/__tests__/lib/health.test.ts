import { beforeEach, describe, expect, it, vi } from "vitest";

const store = vi.hoisted(() => {
  process.env.BASE_RPC_URL = "https://rpc.example/secret-key";
  process.env.BASE_PAYMENT_VAULT = `0x${"11".repeat(20)}`;
  process.env.BASE_SUBSCRIPTION_MANAGER = `0x${"22".repeat(20)}`;
  return { rows: async (): Promise<unknown[]> => [] };
});
vi.mock("@/lib/db", () => ({
  db: { select: () => ({ from: () => ({ where: () => store.rows() }) }) },
}));

/** A server that has not been asked before. */
const fresh = async () => {
  vi.resetModules();
  return (await import("@/app/api/health/route")).GET;
};
const ask = async (get?: () => Promise<Response>) => {
  const res = await (get ?? (await fresh()))();
  return { http: res.status, ...(await res.json()) };
};
const row = (key: string, value: string, ageSeconds = 1) => ({
  key,
  value,
  updatedAt: new Date(Date.now() - ageSeconds * 1000),
});
const beat = (age?: number) => row("indexer_heartbeat", "ok", age);
const chain = (key: string, value: object, age?: number) =>
  row(`indexer_chain_${key}`, JSON.stringify(value), age);

describe("GET /api/health", () => {
  beforeEach(() => {
    store.rows = async () => [beat(), chain("base", { status: "ok", contractVersion: "2", chargingStopped: null })];
  });

  it("is 200 when everything runs", async () => {
    expect(await ask()).toEqual({
      http: 200, status: "ok", database: "ok", indexer: "ok", networks: { base: "ok" },
    });
  });

  it("is 503 two minutes after the indexer stopped", async () => {
    store.rows = async () => [beat(121), chain("base", { status: "ok", contractVersion: "2" }, 121)];
    expect(await ask()).toMatchObject({ http: 503, indexer: "failing", networks: { base: "failing" } });
  });

  it("is 503 when a network is behind, was never reported, or is not charged", async () => {
    for (const rows of [
      [beat(), chain("base", { status: "degraded", contractVersion: "2" })],
      [beat()],
      [beat(), row("indexer_chain_base", "not json")],
      [beat(), chain("base", { status: "ok", contractVersion: "2", chargingStopped: "wrong key 0xabc" })],
      // Checkouts are refused on old contracts, and before the version is known.
      [beat(), chain("base", { status: "ok", contractVersion: "1", chargingStopped: null })],
      [beat(), chain("base", { status: "ok", contractVersion: null, chargingStopped: null })],
    ]) {
      store.rows = async () => rows;
      expect(await ask()).toMatchObject({ http: 503, indexer: "ok", networks: { base: "failing" } });
    }
  });

  it("ignores a network that was switched off", async () => {
    store.rows = async () => [beat(), chain("base", { status: "ok", contractVersion: "2" }), chain("polygon", { status: "ok" }, 9_999)];
    expect(await ask()).toMatchObject({ http: 200, networks: { base: "ok" } });
  });

  it("answers when the database fails or hangs, and never says why", async () => {
    store.rows = async () => {
      throw new Error("password of paylix@db is wrong");
    };
    const failed = await ask();
    expect(failed).toMatchObject({ http: 503, database: "failing" });
    expect(JSON.stringify(failed)).not.toMatch(/password|secret/);

    const get = await fresh();
    vi.useFakeTimers();
    store.rows = () => new Promise(() => {});
    const hanging = ask(get);
    await vi.advanceTimersByTimeAsync(5_000);
    vi.useRealTimers();
    expect(await hanging).toMatchObject({ http: 503, database: "failing" });
  });

  it("asks the database once for many visitors, and again after a while", async () => {
    const get = await fresh();
    vi.useFakeTimers();
    try {
      let queries = 0;
      store.rows = async () => {
        queries++;
        return [beat(), chain("base", { status: "ok", contractVersion: "2" })];
      };
      await Promise.all(Array.from({ length: 50 }, () => ask(get)));
      expect(queries).toBe(1);
      await vi.advanceTimersByTimeAsync(3_001);
      expect(await ask(get)).toMatchObject({ http: 200 });
      expect(queries).toBe(2);

      // One that hangs is shared too, but not for ever.
      await vi.advanceTimersByTimeAsync(3_001);
      store.rows = () => {
        queries++;
        return new Promise(() => {});
      };
      for (let i = 0; i < 6; i++) {
        const answer = ask(get);
        await vi.advanceTimersByTimeAsync(5_000);
        expect(await answer).toMatchObject({ http: 503, database: "failing" });
      }
      expect(queries).toBe(3);
      await vi.advanceTimersByTimeAsync(31_000);
      store.rows = async () => [beat(), chain("base", { status: "ok", contractVersion: "2" })];
      expect(await ask(get)).toMatchObject({ http: 200 });
    } finally {
      vi.useRealTimers();
    }
  });
});
