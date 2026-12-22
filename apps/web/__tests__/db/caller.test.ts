// First: it sets the database address before anything opens a connection.
import { call, db, makeKey, makeMember, makeTeam, signIn, TEST_DB, type Team } from "./setup";
import { apiKeys } from "@paylix/db/schema";
import { eq } from "drizzle-orm";
import { beforeEach, describe, expect, it } from "vitest";
import { apiRoute } from "@/lib/api-route";
import { __clearAllBuckets } from "@/lib/rate-limit";
import { PRIVILEGED_ROLES, resolveActiveOrg } from "@/lib/require-active-org";

const whoami = apiRoute({ allowKey: true }, async (_request, caller) =>
  Response.json({
    organizationId: caller.organizationId,
    livemode: caller.livemode,
    role: caller.role,
    userId: caller.userId,
    apiKeyId: caller.apiKeyId,
  }),
);
const adminOnly = apiRoute({ allowKey: true, roles: PRIVILEGED_ROLES }, async () =>
  Response.json({}),
);
const cookieOnly = apiRoute({}, async () => Response.json({}));

describe.skipIf(!TEST_DB)("resolveCaller", () => {
  let team: Team;
  let owner: string;

  beforeEach(async () => {
    __clearAllBuckets();
    team = await makeTeam(false);
    owner = await makeMember(team.id, "owner");
    signIn(null);
  });

  it("accepts a secret key and takes the mode from it", async () => {
    const live = await makeKey(team.id, true);
    expect(await (await call(whoami, { key: live.key })).json()).toEqual({
      organizationId: team.id,
      livemode: true,
      role: "admin",
      userId: null,
      apiKeyId: live.keyId,
    });
  });

  it("accepts a signed-in member", async () => {
    signIn({ userId: owner, organizationId: team.id, live: true });
    expect(await (await call(whoami)).json()).toMatchObject({
      organizationId: team.id,
      livemode: true,
      role: "owner",
      userId: owner,
      apiKeyId: null,
    });
  });

  it("uses only the key when a cookie is sent along", async () => {
    const other = await makeTeam(false);
    signIn({ userId: owner, organizationId: team.id, live: true });
    expect(await (await call(whoami, { key: other.key })).json()).toMatchObject({
      organizationId: other.id,
      livemode: false,
      userId: null,
    });
  });

  it.each(["Bearer", "Bearer ", "Bearer nonsense", "bearer sk_live_0123456789abcdef0123", "BEARER x"])(
    "never falls back to the cookie for %j",
    async (authorization) => {
      signIn({ userId: owner, organizationId: team.id });
      expect((await call(whoami, { headers: { authorization } })).status).toBe(401);
      expect((await call(cookieOnly, { headers: { authorization } })).status).toBe(401);
    },
  );

  it("ignores basic auth added by a proxy", async () => {
    signIn({ userId: owner, organizationId: team.id });
    const headers = { authorization: "Basic dXNlcjpwYXNz" };
    expect((await call(whoami, { headers })).status).toBe(200);
  });

  it("refuses a valid key where keys are not allowed", async () => {
    expect((await call(cookieOnly, { key: team.key })).status).toBe(401);
    const direct = await call(async () => {
      const ctx = await resolveActiveOrg();
      return ctx.ok ? Response.json({}) : ctx.response;
    }, { key: team.key });
    expect(direct.status).toBe(401);
  });

  it("refuses a revoked, publishable or mislabelled key", async () => {
    await db.update(apiKeys).set({ isActive: false }).where(eq(apiKeys.id, team.keyId));
    expect((await call(whoami, { key: team.key })).status).toBe(401);

    const flipped = await makeKey(team.id, false);
    await db.update(apiKeys).set({ livemode: true }).where(eq(apiKeys.id, flipped.keyId));
    expect((await call(whoami, { key: flipped.key })).status).toBe(401);
    expect((await call(whoami, { key: flipped.key.replace("sk_", "pk_") })).status).toBe(401);
  });

  it("refuses a removed member whose session still names the team", async () => {
    const outsider = await makeMember(team.id, null);
    signIn({ userId: outsider, organizationId: team.id });
    expect((await call(whoami)).status).toBe(403);
  });

  it("checks the role", async () => {
    const member = await makeMember(team.id, "member");
    signIn({ userId: member, organizationId: team.id });
    expect((await call(adminOnly)).status).toBe(403);
    signIn({ userId: owner, organizationId: team.id });
    expect((await call(adminOnly)).status).toBe(200);
    signIn(null);
    expect((await call(adminOnly, { key: team.key })).status).toBe(200);
    expect((await call(adminOnly)).status).toBe(401);
  });

  it("answers on a route without an id, where Next gives no params at all", async () => {
    await call(whoami, { key: team.key });
    const response = await whoami(new Request("http://test/api/x"), {
      params: Promise.resolve(undefined) as never,
    });
    expect(response.status).toBe(200);
  });

  it("tells a key its rate limit, and when to come back", async () => {
    const first = await call(whoami, { key: team.key });
    expect(first.headers.get("ratelimit-limit")).toBe("250");
    expect(first.headers.get("ratelimit-remaining")).toBe("249");
    expect(Number(first.headers.get("ratelimit-reset"))).toBeGreaterThan(0);
    let last = first;
    for (let i = 0; i < 250; i++) last = await call(whoami, { key: team.key });
    expect(last.status).toBe(429);
    expect(last.headers.get("ratelimit-remaining")).toBe("0");
    expect(Number(last.headers.get("retry-after"))).toBeGreaterThan(0);
  }, 30_000);
});
