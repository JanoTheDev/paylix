import { randomUUID } from "node:crypto";
import { webhookDeliveries, webhooks } from "@paylix/db/schema";
import { enqueueWebhook } from "@paylix/db/webhook-outbox";
import { and, eq } from "drizzle-orm";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { call, db, makeMember, makeTeam, signIn, type Team, TEST_DB } from "./setup";

// The routes ask DNS about an address when it is registered.
vi.mock("node:dns", () => ({
  lookup: (_host: string, _options: object, done: (e: null, a: unknown) => void) =>
    done(null, [{ address: "8.8.8.8", family: 4 }]),
}));

const root = await import("@/app/api/webhooks/route");
const one = await import("@/app/api/webhooks/[id]/route");
const rotate = await import("@/app/api/webhooks/[id]/rotate-secret/route");
const sendTest = await import("@/app/api/webhooks/[id]/send-test/route");
const deliveriesOf = await import("@/app/api/webhooks/[id]/deliveries/route");
const deliveries = await import("@/app/api/webhooks/deliveries/route");
const replay = await import("@/app/api/webhooks/deliveries/[id]/replay/route");
const dispatchWebhooks = (
  organizationId: string,
  event: string,
  data: Record<string, unknown>,
  livemode: boolean,
) => enqueueWebhook(db, { organizationId, livemode, event, data });

const URL_ = "https://shop.example/hook";

describe.skipIf(!TEST_DB)("webhook routes", () => {
  let team: Team;
  let other: Team;
  beforeAll(async () => {
    team = await makeTeam(true);
    other = await makeTeam(true);
  });
  afterEach(() => signIn(null));

  async function create(t: Team, events = ["payment.confirmed"]) {
    const res = await call(root.POST, { key: t.key, body: { url: URL_, events } });
    expect(res.status).toBe(201);
    return res.json();
  }
  /** Stands in for the indexer: records an answer for the next waiting delivery. */
  async function endpointAnswers(webhookId: string, result: Partial<typeof webhookDeliveries.$inferInsert>) {
    await vi.waitFor(async () => {
      const done = await db
        .update(webhookDeliveries)
        .set({ attempts: 1, nextRetryAt: null, ...result })
        .where(and(eq(webhookDeliveries.webhookId, webhookId), eq(webhookDeliveries.status, "pending")))
        .returning({ id: webhookDeliveries.id });
      expect(done).toHaveLength(1);
    }, 5_000);
  }

  it("shows the secret once, on creation", async () => {
    const hook = await create(team);
    expect(hook.secret).toMatch(/^whsec_[0-9a-f]{64}$/);
    for (const res of [
      await call(root.GET, { key: team.key }),
      await call(one.GET, { key: team.key, params: { id: hook.id } }),
      await call(one.PATCH, {
        key: team.key,
        method: "PATCH",
        body: { isActive: true },
        params: { id: hook.id },
      }),
    ]) {
      expect(res.status).toBe(200);
      expect(await res.text()).not.toMatch(/secret/i);
    }
  });

  it("refuses private addresses, operator events and an empty change", async () => {
    const refused = async (body: unknown) =>
      (await call(root.POST, { key: team.key, body })).status;
    expect(await refused({ url: "https://[::ffff:10.0.0.5]/", events: ["payment.confirmed"] })).toBe(400);
    expect(await refused({ url: "http://shop.example/", events: ["payment.confirmed"] })).toBe(400);
    expect(await refused({ url: URL_, events: ["system.relayer_balance_low"] })).toBe(400);
    const hook = await create(team);
    const patch = await call(one.PATCH, {
      key: team.key,
      method: "PATCH",
      body: {},
      params: { id: hook.id },
    });
    expect(patch.status).toBe(400);
  });

  it("stops at 20 endpoints per team and mode", async () => {
    const busy = await makeTeam(true);
    await db.insert(webhooks).values(
      Array.from({ length: 20 }, (_, i) => ({
        organizationId: busy.id,
        url: `${URL_}/${i}`,
        secret: "s",
        events: ["payment.confirmed"],
        livemode: i > 0,
      })),
    );
    await create(busy);
    const body = { url: URL_, events: ["payment.confirmed"] };
    expect((await call(root.POST, { key: busy.key, body })).status).toBe(409);
  });

  it("keeps other teams, the other mode, bad ids and plain members out", async () => {
    const hook = await create(team);
    await dispatchWebhooks(team.id, "payment.confirmed", {}, true);
    const [delivery] = await db
      .select()
      .from(webhookDeliveries)
      .where(eq(webhookDeliveries.webhookId, hook.id));
    const test = { ...(await makeTeam(false)) };
    for (const key of [other.key, test.key]) {
      for (const [handler, method, id] of [
        [one.GET, "GET", hook.id],
        [one.DELETE, "DELETE", hook.id],
        [rotate.POST, "POST", hook.id],
        [deliveriesOf.GET, "GET", hook.id],
        [replay.POST, "POST", delivery.id],
        [one.GET, "GET", "nonsense"],
        [rotate.POST, "POST", "nonsense"],
      ] as const) {
        expect((await call(handler, { key, method, params: { id } })).status).toBe(404);
      }
      const list = await (await call(deliveries.GET, { key })).json();
      expect(list.deliveries).toEqual([]);
    }
    const userId = await makeMember(team.id, "member");
    signIn({ userId, organizationId: team.id, live: true });
    expect((await call(rotate.POST, { method: "POST", params: { id: hook.id } })).status).toBe(403);
    expect((await call(root.POST, { body: { url: URL_, events: ["payment.confirmed"] } })).status).toBe(403);
  });

  it("rotates the secret and keeps the one the receiver has for a day", async () => {
    const hook = await create(team);
    const press = async () =>
      (await call(rotate.POST, { key: team.key, method: "POST", params: { id: hook.id } })).json();
    const first = await press();
    expect(first.secret).not.toBe(hook.secret);
    const hours = (Date.parse(first.previousSecretExpiresAt) - Date.now()) / 3_600_000;
    expect(hours).toBeGreaterThan(23.9);
    expect(hours).toBeLessThan(24.1);

    // The first answer was lost and the button was pressed again.
    const second = await press();
    let [row] = await db.select().from(webhooks).where(eq(webhooks.id, hook.id));
    expect(row).toMatchObject({ secret: second.secret, previousSecret: hook.secret });

    await db
      .update(webhooks)
      .set({ previousSecretExpiresAt: new Date(Date.now() - 1000) })
      .where(eq(webhooks.id, hook.id));
    await press();
    [row] = await db.select().from(webhooks).where(eq(webhooks.id, hook.id));
    expect(row.previousSecret).toBe(second.secret);
  });

  it("answers 200 with what the endpoint did with a test event", async () => {
    const hook = await create(team);
    const answer = call(sendTest.POST, {
      key: team.key,
      body: { event: "payment.confirmed" },
      params: { id: hook.id },
    });
    await endpointAnswers(hook.id, { status: "failed", httpStatus: 500, lastError: "http_500" });
    const res = await answer;
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      deliveryId: expect.any(String),
      eventId: expect.stringMatching(/^evt_test_/),
      status: "failed",
      httpStatus: 500,
      error: "http_500",
    });
    const [row] = await db
      .select()
      .from(webhookDeliveries)
      .where(eq(webhookDeliveries.webhookId, hook.id));
    // Listed under the live endpoint, but marked as not real for the receiver.
    expect(row.livemode).toBe(true);
    expect(row.payload).toMatchObject({ id: row.eventId, livemode: false });
  });

  it("replays with the same event id, as a new delivery", async () => {
    const hook = await create(team);
    await dispatchWebhooks(team.id, "payment.confirmed", { paymentId: "p1" }, true);
    await endpointAnswers(hook.id, { status: "delivered", httpStatus: 200 });
    const [first] = await db
      .select()
      .from(webhookDeliveries)
      .where(eq(webhookDeliveries.webhookId, hook.id));
    const answer = call(replay.POST, {
      key: team.key,
      method: "POST",
      params: { id: first.id },
    });
    await endpointAnswers(hook.id, { status: "delivered", httpStatus: 204 });
    expect(await (await answer).json()).toMatchObject({ status: "delivered", httpStatus: 204 });

    const list = await (
      await call(deliveriesOf.GET, { key: team.key, params: { id: hook.id } })
    ).json();
    expect(list.has_more).toBe(false);
    expect(list.deliveries).toHaveLength(2);
    expect(new Set(list.deliveries.map((d: { id: string }) => d.id)).size).toBe(2);
    for (const d of list.deliveries) {
      expect(d).toMatchObject({ eventId: first.eventId, payload: { data: { paymentId: "p1" } } });
    }
  });

  it("says so when nothing sends", async () => {
    const hook = await create(team);
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      const answer = call(sendTest.POST, {
        key: team.key,
        body: { event: "payment.confirmed" },
        params: { id: hook.id },
      });
      await vi.waitFor(async () =>
        expect(
          await db.$count(webhookDeliveries, eq(webhookDeliveries.webhookId, hook.id)),
        ).toBe(1),
      );
      vi.setSystemTime(Date.now() + 13_000);
      expect(await (await answer).json()).toMatchObject({
        status: "pending",
        error: "not_sent_yet",
      });
    } finally {
      vi.useRealTimers();
    }
  });

  it("filters and pages the list over all endpoints", async () => {
    const fresh = await makeTeam(true);
    const a = await create(fresh, ["payment.confirmed", "invoice.issued"]);
    const b = await create(fresh);
    await dispatchWebhooks(fresh.id, "payment.confirmed", {}, true);
    await dispatchWebhooks(fresh.id, "invoice.issued", {}, true);
    await dispatchWebhooks(fresh.id, "payment.confirmed", {}, false);
    const get = async (query: string) => {
      const res = await call(deliveries.GET, {
        key: fresh.key,
        path: `/api/webhooks/deliveries?${query}`,
      });
      return { status: res.status, ...(await res.json()) };
    };
    expect((await get("")).deliveries).toHaveLength(3);
    expect((await get("event=invoice.issued")).deliveries).toHaveLength(1);
    expect((await get(`webhook_id=${b.id}`)).deliveries).toHaveLength(1);
    expect((await get(`webhook_id=${a.id}&status=pending`)).deliveries).toHaveLength(2);
    const page = await get("limit=2");
    expect(page.has_more).toBe(true);
    const rest = await get(`limit=2&starting_after=${page.deliveries[1].id}`);
    expect(rest).toMatchObject({ has_more: false, deliveries: [expect.anything()] });
    expect((await get("status=lost")).status).toBe(400);
    expect((await get("webhook_id=nonsense")).status).toBe(400);
    expect((await get(`webhook_id=${randomUUID()}`)).status).toBe(404);
  });
});
