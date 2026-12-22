import { systemStatus } from "@paylix/db/schema";
import { eq } from "drizzle-orm";
import { beforeEach, describe, expect, it } from "vitest";
import { db, HAS_DB } from "./setup-db";
import { writeHeartbeat } from "../chain-health";
import { closeGaps, getLastBlock, listGaps, setLastBlock } from "../cursor";

const put = (key: string, value: string) => db.insert(systemStatus).values({ key, value });

describe.skipIf(!HAS_DB)("positions in system_status", () => {
  beforeEach(async () => {
    await db.delete(systemStatus);
  });

  it("starts at nothing, moves forward and never back", async () => {
    expect(await getLastBlock("base")).toBeNull();
    await setLastBlock("base", 100n);
    await setLastBlock("base", 99n);
    expect(await getLastBlock("base")).toBe(100n);
    await setLastBlock("base", 1_000n);
    expect(await getLastBlock("base")).toBe(1_000n);
  });

  it("takes over the position furthest behind from the older version", async () => {
    await put("cursor_base_live_0xaa_PaymentReceived", "900");
    await put("cursor_base_live_0xbb_SubscriptionCreated", "850");
    await put("cursor_base-sepolia_test_0xaa_PaymentReceived", "10");
    expect(await getLastBlock("base")).toBe(850n);
    await setLastBlock("base", 950n);
    expect(await getLastBlock("base")).toBe(950n);
  });

  it("lists the ranges that were left out and forgets those read since", async () => {
    await put(
      "backfill_gap_base_live_0xaa_PaymentReceived",
      "100-200@2026-01-01T00:00:00Z,300-400@2026-01-02T00:00:00Z",
    );
    expect((await listGaps()).map((gap) => [gap.networkKey, gap.from, gap.to])).toEqual([
      ["base", 100n, 200n],
      ["base", 300n, 400n],
    ]);
    await closeGaps("base", 50n, 250n);
    expect((await listGaps()).map((gap) => gap.from)).toEqual([300n]);
    await closeGaps("base", 300n, 400n);
    expect(await listGaps()).toEqual([]);
  });

  it("writes one row per network and the worst state for the whole", async () => {
    const chain = { livemode: true, head: "1", cursor: "1", contractVersion: "2", error: null };
    await writeHeartbeat(
      db,
      [
        { ...chain, networkKey: "base", status: "ok" },
        { ...chain, networkKey: "base-sepolia", status: "degraded" },
      ],
      { "base-sepolia 0xbb": "wrong key" },
    );
    const value = async (key: string) =>
      (await db.select().from(systemStatus).where(eq(systemStatus.key, key)))[0].value!;
    expect(await value("indexer_heartbeat")).toBe("degraded");
    expect(JSON.parse(await value("indexer_chain_base"))).toMatchObject({
      status: "ok",
      chargingStopped: null,
    });
    expect(JSON.parse(await value("indexer_chain_base-sepolia"))).toMatchObject({
      status: "degraded",
      chargingStopped: "wrong key",
    });
  });
});
