import { customerNotificationPreferences } from "@paylix/db/schema";
import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { signUnsubscribeToken } from "@/lib/portal-tokens";
import { call, db, makeCustomer, makeTeam, TEST_DB } from "./setup";

const { GET, POST } = await import("@/app/api/public/unsubscribe/route");

describe.skipIf(!TEST_DB)("unsubscribe link", () => {
  it("does nothing when opened, and works with one press", async () => {
    const { id } = await makeCustomer(await makeTeam());
    const path = `/api/public/unsubscribe?token=${signUnsubscribeToken(id, "receipts")}`;
    const saved = async () =>
      (
        await db
          .select({ optedIn: customerNotificationPreferences.optedIn })
          .from(customerNotificationPreferences)
          .where(eq(customerNotificationPreferences.customerId, id))
      ).map((row) => row.optedIn);

    const opened = await call(GET, { path });
    expect(await opened.text()).toContain('<form method="POST"');
    expect(await saved()).toEqual([]);

    // What a mail program sends.
    expect((await call(POST, { path, method: "POST" })).status).toBe(200);
    expect(await saved()).toEqual([false]);
    await call(POST, { path: `${path}&action=resubscribe`, method: "POST" });
    expect(await saved()).toEqual([true]);
  });

  it("refuses a forged link", async () => {
    const { id } = await makeCustomer(await makeTeam());
    const path = `/api/public/unsubscribe?token=${id}.receipts.${"0".repeat(64)}`;
    expect((await call(GET, { path })).status).toBe(400);
    expect((await call(POST, { path, method: "POST" })).status).toBe(400);
  });
});
