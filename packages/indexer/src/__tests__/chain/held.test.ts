import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { ChainEvent } from "../../events";
import { canRun, DAY, type Lab, startLab } from "./lab";

vi.mock("../../emails/send-subscription-email", () => ({ sendSubscriptionEmail: async () => {} }));

describe.skipIf(!canRun)("an old past-due event that is read again", () => {
  let lab: Lab;
  beforeAll(async () => {
    lab = await startLab();
  });
  afterAll(() => lab?.stop());

  it("says nothing of a subscription that is only held, and still counts once it is due", async () => {
    if (!lab.isV2) return;
    const { handleEvent } = await import("../../handlers");
    const sub = await lab.subscribe(await lab.makeBuyer());
    const id = BigInt(sub.onChainId as string);
    await lab.send("holdSubscription", [id], lab.relayer);
    const old = {
      type: "SubscriptionPastDue",
      args: { subscriptionId: id },
      networkKey: "base-sepolia",
      livemode: false,
      contract: lab.managerAddress,
      txHash: `0x${"ab".repeat(32)}`,
      blockNumber: 1n,
      logIndex: 0,
    } as unknown as ChainEvent;

    await handleEvent(old);
    expect((await lab.reload(sub.id)).status).toBe("active");
    expect(await lab.events(sub.id)).toEqual([]);

    await lab.change(sub.id, { nextChargeDate: new Date(Date.now() - DAY * 1000) });
    await handleEvent(old);
    expect((await lab.reload(sub.id)).status).toBe("past_due");
  });
});
