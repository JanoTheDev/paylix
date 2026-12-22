import { randomUUID } from "node:crypto";
import { apiKeys, auditLogs } from "@paylix/db/schema";
import { and, eq } from "drizzle-orm";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { TEST_DB, call, db, makeMember, makeTeam, signIn } from "./setup";
import { DELETE } from "@/app/api/keys/[id]/route";
import { POST as ROTATE } from "@/app/api/keys/[id]/rotate/route";
import { POST } from "@/app/api/keys/route";
import { authenticateApiKey } from "@/lib/api-auth";

const works = async (key: string) =>
  (await authenticateApiKey({ headers: new Headers({ authorization: `Bearer ${key}` }) })) !== null;
const audited = (id: string, action: string) =>
  vi.waitFor(async () => {
    const [row] = await db
      .select()
      .from(auditLogs)
      .where(and(eq(auditLogs.resourceId, id), eq(auditLogs.action, action)));
    expect(row).toBeTruthy();
    return row;
  });

describe.skipIf(!TEST_DB)("API keys", () => {
  let organizationId = "";
  let owner = "";
  beforeAll(async () => {
    organizationId = (await makeTeam()).id;
    owner = await makeMember(organizationId, "owner");
  });

  const create = async (live = false) => {
    signIn({ userId: owner, organizationId, live });
    const res = await call(POST, { body: { name: "server", type: "secret" } });
    expect(res.status).toBe(201);
    return (await res.json()) as { id: string; key: string };
  };
  const rotate = (id: string, headers = {}) =>
    call(ROTATE, { body: { grace: "none" }, params: { id }, headers });

  it("logs what happens to a live key as live", async () => {
    const { id } = await create(true);
    expect((await audited(id, "api_key.created")).livemode).toBe(true);
    await rotate(id);
    expect((await audited(id, "api_key.rotated")).livemode).toBe(true);
    await call(DELETE, { method: "DELETE", params: { id } });
    expect((await audited(id, "api_key.revoked")).livemode).toBe(true);
  });

  it("makes no publishable keys", async () => {
    signIn({ userId: owner, organizationId });
    const res = await call(POST, { body: { name: "web", type: "publishable" } });
    expect(res.status).toBe(400);
  });

  it("answers 404 for an id that is none", async () => {
    signIn({ userId: owner, organizationId });
    expect((await call(DELETE, { method: "DELETE", params: { id: "nope" } })).status).toBe(404);
    expect((await rotate("nope")).status).toBe(404);
  });

  it("never hands out a dead key when two people rotate at once", async () => {
    for (let round = 0; round < 8; round++) {
      const { id } = await create();
      const both = await Promise.all(
        [1, 2].map(() => call(ROTATE, { body: { grace: "7d" }, params: { id } })),
      );
      expect(both.some((a) => a.status === 200)).toBe(true);
      for (const res of both) {
        if (res.status === 200) expect(await works((await res.json()).key)).toBe(true);
        else expect(res.status).toBe(409);
      }
    }
  });

  it("does not bring back a key that is revoked meanwhile", async () => {
    for (let i = 0; i < 5; i++) {
      const { id } = await create();
      await Promise.all([rotate(id), call(DELETE, { method: "DELETE", params: { id } })]);
      const [row] = await db.select().from(apiKeys).where(eq(apiKeys.id, id));
      expect(row.isActive).toBe(false);
    }
  });

  it("does not keep the new key for a repeated request", async () => {
    const { id } = await create();
    const headers = { "idempotency-key": randomUUID() };
    const { key } = await (await rotate(id, headers)).json();
    const repeat = await rotate(id, headers);
    expect(repeat.status).toBe(409);
    expect(await repeat.text()).not.toContain(key);
    expect(await works(key)).toBe(true);
  });

  it("lets a member neither make, rotate nor revoke one", async () => {
    const { id } = await create();
    signIn({ userId: await makeMember(organizationId, "member"), organizationId });
    expect((await call(POST, { body: { name: "x", type: "secret" } })).status).toBe(403);
    expect((await rotate(id)).status).toBe(403);
    expect((await call(DELETE, { method: "DELETE", params: { id } })).status).toBe(403);
  });
});
