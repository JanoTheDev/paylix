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

import { GET } from "@/app/api/health/route";

const ask = async () => {
  const res = await GET();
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
    store.rows = async () => [beat(), chain("base", { status: "ok", chargingStopped: null })];
  });

  it("is 200 when everything runs", async () => {
    expect(await ask()).toEqual({
      http: 200, status: "ok", database: "ok", indexer: "ok", networks: { base: "ok" },
    });
  });

  it("is 503 two minutes after the indexer stopped", async () => {
    store.rows = async () => [beat(121), chain("base", { status: "ok" }, 121)];
    expect(await ask()).toMatchObject({ http: 503, indexer: "failing", networks: { base: "failing" } });
  });

  it("is 503 when a network is behind, was never reported, or is not charged", async () => {
    for (const rows of [
      [beat(), chain("base", { status: "degraded" })],
      [beat()],
      [beat(), row("indexer_chain_base", "not json")],
      [beat(), chain("base", { status: "ok", chargingStopped: "wrong key 0xabc" })],
    ]) {
      store.rows = async () => rows;
      expect(await ask()).toMatchObject({ http: 503, indexer: "ok", networks: { base: "failing" } });
    }
  });

  it("ignores a network that was switched off", async () => {
    store.rows = async () => [beat(), chain("base", { status: "ok" }), chain("polygon", { status: "ok" }, 9_999)];
    expect(await ask()).toMatchObject({ http: 200, networks: { base: "ok" } });
  });

  it("answers when the database fails or hangs, and never says why", async () => {
    store.rows = async () => {
      throw new Error("password of paylix@db is wrong");
    };
    const failed = await ask();
    expect(failed).toMatchObject({ http: 503, database: "failing" });
    expect(JSON.stringify(failed)).not.toMatch(/password|secret/);

    vi.useFakeTimers();
    store.rows = () => new Promise(() => {});
    const hanging = ask();
    await vi.advanceTimersByTimeAsync(5_000);
    vi.useRealTimers();
    expect(await hanging).toMatchObject({ http: 503, database: "failing" });
  });
});
