import { afterEach, describe, expect, it, vi } from "vitest";
import type { ChainEvent } from "../events";
import * as listener from "../listener";

const chain = vi.hoisted(() => ({
  heads: {} as Record<string, () => bigint>,
  reads: [] as Array<{ url: string; from: bigint; to: bigint; address: string[] }>,
  cursors: new Map<string, bigint>(),
  kept: [] as ChainEvent[],
  logs: [] as unknown[],
}));

vi.mock("../config", async () => {
  const deployment = (networkKey: string, livemode: boolean) => ({
    networkKey,
    livemode,
    chain: {},
    rpcUrl: networkKey,
    paymentVault: `0x${"a1".repeat(20)}`,
    subscriptionManager: `0x${"b2".repeat(20)}`,
    retiredSubscriptionManagers: networkKey === "base" ? [`0x${"b3".repeat(20)}`] : [],
  });
  return {
    deployments: [deployment("base", true), deployment("base-sepolia", false)],
    parsePositiveIntEnv: (name: string, fallback: number) =>
      name === "RPC_POLL_INTERVAL_MS" ? 5 : fallback,
    parseNonNegativeIntEnv: (name: string, fallback: number) =>
      name === "BACKFILL_DELAY_MS" ? 0 : fallback,
  };
});
vi.mock("../cursor", () => ({
  getLastBlock: async (key: string) => chain.cursors.get(key) ?? null,
  setLastBlock: async (key: string, block: bigint) => {
    if (block > (chain.cursors.get(key) ?? -1n)) chain.cursors.set(key, block);
  },
}));
vi.mock("../unmatched", () => ({
  applyOrKeep: async (event: ChainEvent) => {
    chain.kept.push(event);
    return { done: true };
  },
}));
vi.mock("viem", async (original) => ({
  ...(await original<typeof import("viem")>()),
  http: (url: string) => url,
  createPublicClient: ({ transport }: { transport: string }) => ({
    getBlockNumber: async () => chain.heads[transport](),
    getCode: async () => "0x60",
    readContract: async () => "2",
    getLogs: async (args: { fromBlock: bigint; toBlock: bigint; address: string[] }) => {
      chain.reads.push({
        url: transport,
        from: args.fromBlock,
        to: args.toBlock,
        address: args.address,
      });
      return [];
    },
  }),
}));

describe("the listener", () => {
  afterEach(async () => {
    listener.stopListener();
    await listener.waitForListenerDrain();
    chain.reads.length = 0;
    chain.cursors.clear();
  });
  const start = () => {
    vi.spyOn(console, "log").mockImplementation(() => {});
    vi.spyOn(console, "warn").mockImplementation(() => {});
    vi.spyOn(console, "error").mockImplementation(() => {});
    listener.startListener();
  };

  it("lets a dead network stop only itself, and heals when it answers", async () => {
    let alive = false;
    chain.heads = {
      base: () => 1_000n,
      "base-sepolia": () => {
        if (!alive) throw new Error("connect ECONNREFUSED https://rpc.example.com/key");
        return 500n;
      },
    };
    start();
    await vi.waitFor(() => expect(listener.isChainCaughtUp("base")).toBe(true));
    await vi.waitFor(() =>
      expect(listener.getChainHealth()).toMatchObject([
        { networkKey: "base", status: "ok", contractVersion: "2" },
        { networkKey: "base-sepolia", status: "degraded" },
      ]),
    );
    expect(listener.getChainHealth()[1].error).not.toContain("rpc.example.com");
    expect(listener.isChainCaughtUp("base-sepolia")).toBe(false);
    alive = true;
    await vi.waitFor(() => expect(listener.isChainCaughtUp("base-sepolia")).toBe(true), 3_000);
  });

  it("reads everything since the last stop, however long ago", async () => {
    chain.cursors.set("base", 100n);
    chain.heads = { base: () => 60_000n, "base-sepolia": () => 20n };
    start();
    await vi.waitFor(() => expect(listener.isChainCaughtUp("base")).toBe(true), 5_000);
    const reads = chain.reads.filter((read) => read.url === "base");
    // Eight blocks again, then without a hole up to the confirmed head.
    expect(reads[0].from).toBe(93n);
    let next = 93n;
    for (const read of reads) {
      if (read.from !== next) break;
      next = read.to + 1n;
    }
    expect(next).toBe(60_000n - 5n + 1n);
  });

  it("asks old and new contracts, in one request", async () => {
    chain.heads = { base: () => 50n, "base-sepolia": () => 50n };
    start();
    await vi.waitFor(() => expect(listener.isChainCaughtUp("base")).toBe(true));
    const read = chain.reads.find(({ url }) => url === "base");
    expect(read?.address).toHaveLength(3);
  });
});
