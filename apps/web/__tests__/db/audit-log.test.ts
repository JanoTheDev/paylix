// First: it sets the database address before anything opens a connection.
import { db, makeMember, makeTeam, signIn, TEST_DB } from "./setup";
import { auditLogs } from "@paylix/db/schema";
import { beforeAll, describe, expect, it } from "vitest";
import AuditLogPage from "@/app/(dashboard)/audit-log/page";

describe.skipIf(!TEST_DB)("audit log", () => {
  beforeAll(async () => {
    const team = await makeTeam();
    const other = await makeTeam();
    signIn({ userId: await makeMember(team.id, "owner"), organizationId: team.id });
    const at = new Date("2026-01-01T23:30:00Z");
    const row = { organizationId: team.id, action: "a", resourceType: "product", livemode: false };
    await db.insert(auditLogs).values([
      ...Array.from({ length: 53 }, (_, i) => ({ ...row, resourceId: `r${i}`, createdAt: at })),
      { ...row, action: "b", resourceId: "p", details: { apiKeyId: team.keyId } },
      { ...row, action: "c", resourceType: "invitation", resourceId: "secret-link" },
      { ...row, action: "live", resourceId: "live", livemode: true },
      { ...row, action: "other", resourceId: "other", organizationId: other.id },
    ]);
  });
  const read = async (query: Record<string, string>) =>
    (await AuditLogPage({ searchParams: Promise.resolve(query) })).props;

  it("pages through rows of the same moment, and shows no other mode or team", async () => {
    const first = await read({});
    expect(first.rows).toHaveLength(50);
    const next = new URL(first.paging.olderHref, "http://x").searchParams;
    const second = await read(Object.fromEntries(next));
    expect(second.paging.olderHref).toBeNull();
    const seen = [...first.rows, ...second.rows].map((r) => r.resourceId);
    expect(new Set(seen).size).toBe(55);
    expect(seen).toHaveLength(55);
    expect(seen).not.toContain("live");
    expect(seen).not.toContain("other");
    expect(first.actions).toEqual(["a", "b", "c"]);
  });

  it("names the API key that did it", async () => {
    const { rows } = await read({ action: "b" });
    expect(rows).toHaveLength(1);
    expect(rows[0].apiKeyName).toBe("test key");
  });

  it("shows under Team who was invited or joined too", async () => {
    const { rows } = await read({ about: "team" });
    expect(rows.map((row: { action: string }) => row.action)).toContain("c");
  });

  it("never shows the link of an invitation, nor finds an entry by it", async () => {
    const { rows } = await read({ action: "c" });
    expect(rows).toHaveLength(1);
    expect(rows[0].resourceId).toBeNull();
    expect((await read({ q: "secret" })).rows).toHaveLength(0);
  });

  it("includes all of the last day, and finds an entry by its ID", async () => {
    expect((await read({ from: "2026-01-01", to: "2026-01-01" })).rows).toHaveLength(50);
    expect((await read({ to: "2025-12-31" })).rows).toHaveLength(0);
    expect((await read({ q: "r52" })).rows).toHaveLength(1);
  });
});
