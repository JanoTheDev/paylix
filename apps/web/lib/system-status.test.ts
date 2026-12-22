import http from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, expect, it, vi } from "vitest";
import { base, baseSepolia } from "viem/chains";

const state = vi.hoisted(() => ({ deployments: [] as unknown[] }));
vi.mock("@paylix/config/deployments", () => ({ getDeployments: () => state.deployments }));
import { serviceBalance } from "./system-status";

let calls = 0;
const poor = http.createServer(async (req, res) => {
  calls++;
  let body = "";
  for await (const chunk of req) body += chunk;
  res.setHeader("content-type", "application/json");
  res.end(JSON.stringify({ jsonrpc: "2.0", id: JSON.parse(body).id, result: "0x1" }));
});
const silent = http.createServer(() => {});

beforeAll(async () => {
  for (const server of [poor, silent]) {
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  }
  const url = (s: http.Server) => `http://127.0.0.1:${(s.address() as AddressInfo).port}`;
  state.deployments = [
    { chain: base, rpcUrl: url(poor) },
    { chain: baseSepolia, rpcUrl: url(silent) },
  ];
});
afterAll(() => {
  for (const server of [poor, silent]) {
    server.close();
    server.closeAllConnections();
  }
});

it("answers in time when one chain is silent, and asks once for everybody", async () => {
  const key = `0x${"11".repeat(32)}`;
  const started = Date.now();
  const answers = await Promise.all([serviceBalance(key), serviceBalance(key), serviceBalance(key)]);
  expect(Date.now() - started).toBeLessThan(3_500);
  for (const answer of answers) expect(answer).toEqual({ configured: true, low: true });
  expect(calls).toBe(1);
});

it("says so when there is no usable key", async () => {
  for (const key of [undefined, "", "0x12", "not a key", "00".repeat(32)]) {
    expect(await serviceBalance(key)).toEqual({ configured: false, low: false });
  }
});
