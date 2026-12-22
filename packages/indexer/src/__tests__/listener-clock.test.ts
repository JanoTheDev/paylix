import { base } from "viem/chains";
import { afterEach, expect, it, vi } from "vitest";
import { createChainClient } from "../listener";

vi.mock("../config", () => ({
  config: { databaseUrl: "postgres://nobody@127.0.0.1:1/none" },
  deployments: [],
  parsePositiveIntEnv: (_name: string, fallback: number) => fallback,
  parseNonNegativeIntEnv: (_name: string, fallback: number) => fallback,
}));

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

it("sees new blocks after the clock of the server was set back", async () => {
  let block = 100;
  vi.stubGlobal("fetch", async () =>
    Response.json({ jsonrpc: "2.0", id: 1, result: `0x${(block++).toString(16)}` }),
  );
  vi.useFakeTimers({ toFake: ["Date"] });
  const client = createChainClient({ chain: base, rpcUrl: "http://rpc.test" } as never);
  expect(await client.getBlockNumber()).toBe(100n);
  vi.setSystemTime(Date.now() - 3_600_000);
  expect(await client.getBlockNumber()).toBe(101n);
});
