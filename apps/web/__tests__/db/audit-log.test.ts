import { auditLogs } from "@paylix/db/schema";
import { beforeAll, describe, expect, it } from "vitest";
import { TEST_DB, call, db, makeMember, makeTeam, signIn } from "./setup";
import { GET } from "@/app/api/settings/audit-log/route";

describe.skipIf(!TEST_DB)("audit log", () => {
  beforeAll(async () => {
    const team = await makeTeam();
    signIn({ userId: await makeMember(team.id, "owner"), organizationId: team.id });
    const at = new Date("2026-01-01T00:00:00Z");
    await db.insert(auditLogs).values([
      ...Array.from({ length: 5 }, (_, i) => ({
        organizationId: team.id, action: "a", resourceType: "product", resourceId: `r${i}`, createdAt: at, livemode: false,
      })),
      {
        organizationId: team.id, action: "b", resourceType: "payment", resourceId: "p",
        details: { apiKeyId: team.keyId }, livemode: false,
      },
    ]);
  });
  const read = async (query: string) => {
    const res = await call(GET, { path: `/api/settings/audit-log?${query}` });
    return { status: res.status, body: await res.json() };
  };

  it("pages through rows of the same moment without losing one", async () => {
    const seen: string[] = [];
    let after = "";
    do {
      const { body } = await read(`limit=2${after && `&starting_after=${after}`}`);
      seen.push(...body.logs.map((l: { resourceId: string }) => l.resourceId));
      after = body.has_more ? body.logs.at(-1).id : "";
    } while (after);
    expect(seen.sort()).toEqual(["p", "r0", "r1", "r2", "r3", "r4"]);
  });

  it("refuses a limit that is no number", async () => {
    expect((await read("limit=abc")).status).toBe(400);
    expect((await read("limit=-1")).status).toBe(400);
  });

  it("names the API key that did it, and what can be filtered on", async () => {
    const { body } = await read("action=b");
    expect(body.logs[0].apiKeyName).toBe("test key");
    expect(body.distinctActions).toEqual(["a", "b"]);
    expect(body.distinctResourceTypes).toEqual(["payment", "product"]);
  });
});
