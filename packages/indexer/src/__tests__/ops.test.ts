import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { unmatchedEvents } from "@paylix/db/schema";
import { eq } from "drizzle-orm";
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  db,
  HAS_DB,
  hex,
  keptEvent,
  makeSession,
  makeTeam,
  paymentFor,
  reloadSession,
} from "./setup-db";
import { deployments } from "../config";
import { applyEvents, main } from "../ops";
import { applyOrKeep } from "../unmatched";

describe.skipIf(!HAS_DB)("operator commands", () => {
  const lines: string[] = [];
  beforeEach(async () => {
    lines.length = 0;
    vi.spyOn(console, "log").mockImplementation((line) => void lines.push(String(line)));
    vi.spyOn(console, "warn").mockImplementation(() => {});
    await db.delete(unmatchedEvents);
  });

  async function givenUp() {
    const session = await makeSession(await makeTeam());
    const paid = paymentFor(session, { amount: 1n });
    await applyOrKeep(paid);
    await db
      .update(unmatchedEvents)
      .set({ status: "abandoned", attempts: 9 })
      .where(eq(unmatchedEvents.txHash, paid.txHash));
    return paid;
  }

  it("shows what is stuck", async () => {
    const paid = await givenUp();
    await main(["stuck"]);
    expect(lines.join("\n")).toContain(paid.txHash);
    expect(lines.join("\n")).toContain("Paid 1 base units");
  });

  it("requeues only with --apply", async () => {
    const { txHash } = await givenUp();
    const { id } = await keptEvent(txHash);
    await main(["requeue", id]);
    expect(await keptEvent(txHash)).toMatchObject({ status: "abandoned", attempts: 9 });
    expect(lines.at(-1)).toContain("Nothing was changed");
    await main(["requeue", id, "--apply"]);
    expect(await keptEvent(txHash)).toMatchObject({ status: "pending", attempts: 0 });
  });

  it("re-reads events only with --apply", async () => {
    const session = await makeSession(await makeTeam());
    const paid = paymentFor(session);
    await applyEvents([paid], false);
    expect(lines.at(-1)).toContain("NOT RECORDED");
    expect((await reloadSession(session.id)).status).toBe("viewed");
    await applyEvents([paid], true);
    expect((await reloadSession(session.id)).status).toBe("completed");
    await applyEvents([paid], false);
    expect(lines.at(-1)).toContain("payment recorded");
  });

  it("explains itself when the command is wrong", async () => {
    await expect(main(["rescan", "--from", "1"])).rejects.toThrow("Usage");
    await expect(
      main(["rescan", "--network", "nowhere", "--from", "1", "--to", "2"]),
    ).rejects.toThrow("--network must be one of base-sepolia");
  });

  it("reads only blocks that are deep enough", async () => {
    // Block 100 is the newest, base-sepolia asks for a few on top.
    const receipt = { blockNumber: "0x63", logs: [], transactionHash: hex(32), type: "0x2" };
    const rpc = createServer(async (request, response) => {
      const chunks: Buffer[] = [];
      for await (const chunk of request) chunks.push(chunk);
      const { id, method } = JSON.parse(Buffer.concat(chunks).toString());
      const result =
        method === "eth_blockNumber" ? "0x64" : method === "eth_getLogs" ? [] : receipt;
      response.setHeader("content-type", "application/json");
      response.end(JSON.stringify({ jsonrpc: "2.0", id, result }));
    });
    await new Promise<void>((done) => rpc.listen(0, "127.0.0.1", done));
    const url = deployments[0].rpcUrl;
    deployments[0].rpcUrl = `http://127.0.0.1:${(rpc.address() as AddressInfo).port}`;
    try {
      const rescan = (...args: string[]) => main(["rescan", "--network", "base-sepolia", ...args]);
      await expect(rescan("--tx", hex(32))).rejects.toThrow("not confirmed");
      await expect(rescan("--from", "90", "--to", "100")).rejects.toThrow("not confirmed");
      await rescan("--from", "80", "--to", "90");
      expect(lines).toContain("0 event(s) in blocks 80 to 90.");
    } finally {
      deployments[0].rpcUrl = url;
      rpc.close();
    }
  });
});
