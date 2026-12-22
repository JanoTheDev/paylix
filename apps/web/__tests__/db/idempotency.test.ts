// First: it sets the database address before anything opens a connection.
import { db, makeTeam, TEST_DB, type Team } from "./setup";
import { randomUUID } from "node:crypto";
import { idempotencyKeys } from "@paylix/db/schema";
import { eq } from "drizzle-orm";
import { beforeEach, describe, expect, it } from "vitest";
import { withIdempotency } from "@/lib/idempotency";

describe.skipIf(!TEST_DB)("withIdempotency on a real database", () => {
  let team: Team;
  let key: string;
  let runs: number;

  beforeEach(async () => {
    team = await makeTeam();
    key = randomUUID();
    runs = 0;
  });

  const send = (
    path: string,
    options: {
      body?: string;
      livemode?: boolean;
      status?: number;
      secret?: boolean;
      method?: string;
    } = {},
  ) =>
    withIdempotency(
      new Request(`http://test${path}`, {
        method: options.method ?? "POST",
        headers: { "idempotency-key": key },
        body: options.body ?? "{}",
      }),
      { organizationId: team.id, livemode: options.livemode ?? false },
      async () => {
        runs += 1;
        const run = runs;
        return Response.json({ path, run }, { status: options.status ?? 200 });
      },
      { secretResponse: options.secret },
    );
  const rows = () =>
    db.select().from(idempotencyKeys).where(eq(idempotencyKeys.organizationId, team.id));

  it("replays the same request without running it again", async () => {
    const first = await (await send("/a")).json();
    const second = await (await send("/a")).json();
    expect(second).toEqual(first);
    expect(runs).toBe(1);
  });

  it("refuses the key on another path, method, query or body", async () => {
    await send("/subscriptions/A/pause");
    for (const other of [
      send("/subscriptions/B/pause"),
      send("/subscriptions/A/pause", { method: "PATCH" }),
      send("/subscriptions/A/pause?x=1"),
      send("/subscriptions/A/pause", { body: '{"a":1}' }),
    ]) {
      const response = await other;
      expect(response.status).toBe(409);
      expect((await response.json()).error.code).toBe("idempotency_key_reused");
    }
    expect(runs).toBe(1);
  });

  it("keeps test and live apart", async () => {
    await send("/a", { livemode: false });
    expect((await (await send("/a", { livemode: true })).json()).run).toBe(2);
  });

  it.each([429, 500, 502, 503])("does not keep a %i", async (status) => {
    expect((await send("/a", { status })).status).toBe(status);
    expect((await send("/a", { status: 201 })).status).toBe(201);
    expect(runs).toBe(2);
  });

  it("does not keep a refusal, because the reason may be gone a minute later", async () => {
    for (const status of [400, 404, 409, 429, 503]) {
      expect((await send("/a", { status })).status).toBe(status);
    }
    expect((await send("/a")).status).toBe(200);
  });

  it("never stores a response that holds a secret, and never runs it twice", async () => {
    expect((await send("/a", { secret: true })).status).toBe(200);
    expect((await rows())[0].responseBody).toBeNull();
    const again = await send("/a", { secret: true });
    expect(again.status).toBe(409);
    expect((await again.json()).error.code).toBe("idempotency_response_not_stored");
    expect(runs).toBe(1);
  });

  it("starts over once a key has expired", async () => {
    await send("/a");
    await db
      .update(idempotencyKeys)
      .set({ expiresAt: new Date(Date.now() - 1000) })
      .where(eq(idempotencyKeys.organizationId, team.id));
    expect((await send("/b")).status).toBe(200);
    expect(runs).toBe(2);
  });

  it("lets only one caller take over a crashed request", async () => {
    await send("/a");
    await db
      .update(idempotencyKeys)
      .set({
        completedAt: null,
        responseStatus: null,
        responseBody: null,
        createdAt: new Date(Date.now() - 60 * 60 * 1000),
      })
      .where(eq(idempotencyKeys.organizationId, team.id));
    const responses = await Promise.all(Array.from({ length: 8 }, () => send("/a")));
    expect(responses.every((r) => r.status === 200)).toBe(true);
    expect(runs).toBe(2);
  });

  it("runs once when the same request arrives many times at once", async () => {
    const answers = await Promise.all(
      Array.from({ length: 10 }, async () => (await send("/a")).json()),
    );
    expect(new Set(answers.map((a) => a.run))).toEqual(new Set([1]));
    expect(runs).toBe(1);
  });

  it("refuses a body over the limit before running anything", async () => {
    expect((await send("/a", { body: "x".repeat(300 * 1024) })).status).toBe(413);
    expect(runs).toBe(0);
  });
});
