import { beforeEach, describe, expect, it, vi } from "vitest";

const store = vi.hoisted(() => ({ rows: [] as unknown[] }));
vi.mock("@/lib/db", () => ({
  db: { select: () => ({ from: () => ({ where: async () => store.rows }) }) },
}));

import { GET } from "@/app/api/system/indexer-status/route";

const ask = async (query = "") =>
  (await GET(new Request(`http://localhost/api/system/indexer-status${query}`))).json();
const row = (key: string, value: string, ageSeconds = 1) => ({
  key,
  value,
  updatedAt: new Date(Date.now() - ageSeconds * 1000),
});

describe("GET /api/system/indexer-status", () => {
  beforeEach(() => {
    store.rows = [
      row("indexer_heartbeat", "degraded"),
      row("indexer_chain_base", JSON.stringify({ status: "ok", error: null })),
      row("indexer_chain_base-sepolia", JSON.stringify({ status: "degraded", error: "secret" })),
    ];
  });

  it("does not let a dead test network close a live checkout", async () => {
    expect(await ask("?network=base")).toMatchObject({ online: true, status: "online" });
    expect(await ask("?network=base-sepolia")).toMatchObject({ online: false, status: "starting" });
    expect(await ask()).toMatchObject({ online: false, networks: { base: { online: true } } });
  });

  it("is offline for a silent indexer and for a network it does not read", async () => {
    store.rows = [row("indexer_chain_base", JSON.stringify({ status: "ok" }), 600)];
    expect(await ask("?network=base")).toMatchObject({ online: false, status: "offline" });
    expect(await ask("?network=polygon")).toMatchObject({ status: "offline", lastSeen: null });
    expect(await ask()).toMatchObject({ status: "offline" });
  });

  it("tells the public nothing about the error", async () => {
    expect(JSON.stringify(await ask())).not.toContain("secret");
  });
});
