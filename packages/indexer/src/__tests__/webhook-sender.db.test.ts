import { createHmac, randomUUID } from "node:crypto";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { createTestDatabase, type TestDatabase, testServerUrl } from "./test-db";

interface Received {
  path: string;
  at: number;
  signature: string;
  raw: string;
  body: Record<string, unknown>;
}

describe.skipIf(!testServerUrl)("webhook outbox and sender", () => {
  let database: TestDatabase;
  let sender: typeof import("../webhook-dispatch");
  let outbox: typeof import("@paylix/db/webhook-outbox");
  let db: import("@paylix/db/client").Database;
  let base: string;
  const received: Received[] = [];
  let respond: (req: IncomingMessage, res: ServerResponse) => void;
  const server = createServer((req, res) => {
    let raw = "";
    req.on("data", (c) => {
      raw += c;
    });
    req.on("end", () => {
      received.push({
        path: req.url ?? "",
        at: Date.now(),
        signature: String(req.headers["x-paylix-signature"]),
        raw,
        body: JSON.parse(raw),
      });
      respond(req, res);
    });
  });

  beforeAll(async () => {
    vi.stubEnv("WEBHOOK_ALLOW_PRIVATE_URLS", "true");
    database = await createTestDatabase();
    sender = await import("../webhook-dispatch");
    outbox = await import("@paylix/db/webhook-outbox");
    const { createDb } = await import("@paylix/db/client");
    db = createDb(process.env.DATABASE_URL as string);
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  }, 60_000);

  beforeEach(async () => {
    received.length = 0;
    respond = (_req, res) => res.end("ok");
    await database.sql`TRUNCATE organization CASCADE`;
  });
  afterEach(() => sender.stopWebhookSender());
  afterAll(async () => {
    server.closeAllConnections();
    server.close();
    await database?.drop();
  });

  async function team(): Promise<string> {
    const id = randomUUID();
    await database.sql`INSERT INTO organization (id, name, slug) VALUES (${id}, 't', ${id})`;
    return id;
  }
  async function endpoint(
    org: string,
    path: string,
    { events = ["payment.confirmed"], livemode = true, active = true } = {},
  ): Promise<string> {
    const [row] = await database.sql`
      INSERT INTO webhooks (organization_id, url, secret, events, livemode, is_active)
      VALUES (${org}, ${base + path}, ${`secret-${path}`}, ${events}, ${livemode}, ${active})
      RETURNING id`;
    return row.id;
  }
  const pay = (organizationId: string, livemode = true, data: Record<string, unknown> = {}) =>
    outbox.enqueueWebhook(db, { organizationId, livemode, event: "payment.confirmed", data });
  const rows = () => database.sql`SELECT * FROM webhook_deliveries ORDER BY created_at`;
  const makeDue = () =>
    database.sql`UPDATE webhook_deliveries SET next_retry_at = now() WHERE next_retry_at IS NOT NULL`;
  const settled = async () => {
    await sender.sendDueWebhooks();
    await sender.stopWebhookSender();
  };

  it("writes only for endpoints of the same team, mode and event, and undoes with the caller", async () => {
    const org = await team();
    await endpoint(org, "/yes");
    await endpoint(org, "/test-mode", { livemode: false });
    await endpoint(org, "/other-event", { events: ["invoice.issued"] });
    await endpoint(org, "/off", { active: false });
    await endpoint(await team(), "/other-team");

    await expect(
      db.transaction(async (tx) => {
        await outbox.enqueueWebhook(tx, {
          organizationId: org,
          livemode: true,
          event: "payment.confirmed",
          data: {},
        });
        throw new Error("the payment failed");
      }),
    ).rejects.toThrow("the payment failed");
    expect(await rows()).toHaveLength(0);

    await pay(org, true, { amount: 5n });
    const [row, ...rest] = await rows();
    expect(rest).toHaveLength(0);
    expect(row).toMatchObject({ status: "pending", livemode: true, attempts: 0 });
    expect(row.payload).toEqual({
      id: row.event_id,
      event: "payment.confirmed",
      livemode: true,
      timestamp: expect.any(String),
      data: { amount: "5" },
    });
  });

  it("an endpoint deleted at the same moment does not undo the payment", async () => {
    const org = await team();
    await endpoint(org, "/gone");
    await endpoint(org, "/stays");
    let writing: Promise<void> | undefined;
    await database.sql.begin(async (tx) => {
      await tx`DELETE FROM webhooks WHERE url LIKE '%/gone'`;
      writing = pay(org);
      writing.catch(() => {});
      await new Promise((r) => setTimeout(r, 300));
    });
    await writing;
    expect(await rows()).toHaveLength(1);
  });

  it("sends within two seconds, signed over the bytes on the wire", async () => {
    const org = await team();
    await endpoint(org, "/hook");
    sender.startWebhookSender();
    const start = Date.now();
    await pay(org);
    await vi.waitFor(() => expect(received).toHaveLength(1), 3_000);
    expect(received[0].at - start).toBeLessThan(2_000);
    const [, t, v1] = /^t=(\d+),v1=([0-9a-f]{64})$/.exec(received[0].signature) ?? [];
    expect(v1).toBe(
      createHmac("sha256", "secret-/hook").update(`${t}.${received[0].raw}`).digest("hex"),
    );
    await vi.waitFor(async () =>
      expect((await rows())[0]).toMatchObject({
        status: "delivered",
        attempts: 1,
        http_status: 200,
        response_body: "ok",
        next_retry_at: null,
        locked_until: null,
      }),
    );
  });

  it("retries on schedule with the same id and says why it failed", async () => {
    const org = await team();
    await endpoint(org, "/hook");
    await pay(org);
    respond = (_req, res) => res.writeHead(500).end("boom");
    await settled();
    const [row] = await rows();
    expect(row).toMatchObject({ status: "failed", last_error: "http_500", response_body: "boom" });
    const wait = (row.next_retry_at.getTime() - Date.now()) / 1000;
    expect(wait).toBeGreaterThan(50);
    expect(wait).toBeLessThanOrEqual(60);

    respond = (_req, res) => res.end();
    await settled();
    expect(received).toHaveLength(1);
    await makeDue();
    await settled();
    expect(received.map((r) => r.body.id)).toEqual([row.event_id, row.event_id]);
    expect((await rows())[0]).toMatchObject({ status: "delivered", attempts: 2, last_error: null });
  });

  it("gives up after eight attempts", async () => {
    const org = await team();
    await endpoint(org, "/hook");
    await pay(org);
    respond = (_req, res) => res.writeHead(503).end();
    for (let i = 0; i < 10; i++) {
      await makeDue();
      await settled();
    }
    expect(received).toHaveLength(8);
    expect((await rows())[0]).toMatchObject({ status: "failed", attempts: 8, next_retry_at: null });
  });

  it("does not repeat a failed test event", async () => {
    const id = await endpoint(await team(), "/hook");
    await database.sql`
      INSERT INTO webhook_deliveries (webhook_id, event, payload, livemode)
      VALUES (${id}, 'payment.confirmed', ${database.sql.json({ event_id: "evt_test_1" })}, true)`;
    respond = (_req, res) => res.writeHead(500).end();
    await settled();
    expect((await rows())[0]).toMatchObject({ status: "failed", next_retry_at: null });
  });

  it("an endpoint that hangs delays neither its team nor others, and keeps few places", async () => {
    const org = await team();
    const other = await team();
    await endpoint(org, "/hangs");
    respond = (req, res) => {
      if (req.url !== "/hangs") res.end();
    };
    for (let i = 0; i < 60; i++) await pay(org);
    sender.startWebhookSender();
    await vi.waitFor(() => expect(received.length).toBe(5), 3_000);

    await endpoint(org, "/same-team");
    await endpoint(other, "/other-team");
    const start = Date.now();
    await pay(org);
    await pay(other);
    await vi.waitFor(() => {
      const paths = received.map((r) => r.path);
      expect(paths).toContain("/same-team");
      expect(paths).toContain("/other-team");
    }, 3_000);
    expect(Date.now() - start).toBeLessThan(2_500);
    expect(received.filter((r) => r.path === "/hangs")).toHaveLength(5);
    server.closeAllConnections();
  }, 20_000);

  it("waiting rows of a switched-off endpoint block nobody and are not sent days later", async () => {
    const org = await team();
    const off = await endpoint(org, "/off");
    for (let i = 0; i < 60; i++) await pay(org);
    await database.sql`UPDATE webhooks SET is_active = false WHERE id = ${off}`;
    await endpoint(org, "/good");
    await pay(org);
    await settled();
    expect(received.map((r) => r.path)).toEqual(["/good"]);

    await database.sql`UPDATE webhook_deliveries SET created_at = now() - interval '4 days' WHERE webhook_id = ${off}`;
    await sender.giveUpOnInactiveEndpoints();
    await database.sql`UPDATE webhooks SET is_active = true`;
    await settled();
    expect(received).toHaveLength(1);
  });

  it("two senders share the work without sending anything twice", async () => {
    const org = await team();
    for (let i = 0; i < 8; i++) await endpoint(org, `/${i}`);
    for (let i = 0; i < 5; i++) await pay(org);
    vi.resetModules();
    const second = await import("../webhook-dispatch");
    respond = (_req, res) => setTimeout(() => res.end(), 20);
    sender.startWebhookSender();
    second.startWebhookSender();
    await vi.waitFor(async () => {
      const [{ n }] = await database.sql`SELECT count(*)::int n FROM webhook_deliveries WHERE status = 'delivered'`;
      expect(n).toBe(40);
    }, 15_000);
    await second.stopWebhookSender();
    expect(received).toHaveLength(40);
    expect(new Set(received.map((r) => r.path + r.body.id)).size).toBe(40);
  }, 20_000);

  it("takes over a row whose sender died, but not one being sent", async () => {
    const org = await team();
    await endpoint(org, "/hook");
    await pay(org);
    await database.sql`UPDATE webhook_deliveries SET locked_until = now() + interval '20 seconds'`;
    await settled();
    expect(received).toHaveLength(0);
    await database.sql`UPDATE webhook_deliveries SET locked_until = now() - interval '1 second'`;
    await settled();
    expect(received).toHaveLength(1);
  });

  it("signs with both secrets until the old one expires, the old one last", async () => {
    const org = await team();
    await endpoint(org, "/hook");
    await database.sql`UPDATE webhooks SET previous_secret = 'old', previous_secret_expires_at = now() + interval '1 hour'`;
    await pay(org);
    await settled();
    const [, t, now, old] = /^t=(\d+),v1=(\w+),v1=(\w+)$/.exec(received[0].signature) ?? [];
    const mac = (s: string) => createHmac("sha256", s).update(`${t}.${received[0].raw}`).digest("hex");
    expect([now, old]).toEqual([mac("secret-/hook"), mac("old")]);

    await database.sql`UPDATE webhooks SET previous_secret_expires_at = now() - interval '1 second'`;
    await pay(org);
    await settled();
    expect(received[1].signature).toMatch(/^t=\d+,v1=\w+$/);
  });
});
