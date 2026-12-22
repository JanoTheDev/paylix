import { unmatchedEvents } from "@paylix/db/schema";
import { eq } from "drizzle-orm";
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  db,
  HAS_DB,
  keptEvent,
  makeSession,
  makeTeam,
  paymentFor,
  reloadSession,
} from "./setup-db";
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
});
