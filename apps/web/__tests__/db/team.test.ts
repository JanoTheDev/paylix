import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { promisify } from "node:util";
import { auditLogs, member, user } from "@paylix/db/schema";
import { and, eq } from "drizzle-orm";
import { beforeEach, describe, expect, it } from "vitest";
import { type Person, TEST_DB, db, someone } from "./accounts-setup";
import { POST as MODE } from "@/app/api/mode/route";
import { GET as TEAM } from "@/app/api/settings/team/route";
import { POST as DELETE_ACCOUNT } from "@/app/api/user/delete/route";
import { GET as PAGE_DATA } from "@/app/api/settings/route";

const id = async (person: Person) => (await person.session())?.user.id as string;

describe.skipIf(!TEST_DB)("a team and its people", () => {
  let owner: Person;
  let team = "";
  const join = async (role: string) => {
    const person = await someone();
    await db.insert(member).values({ id: randomUUID(), organizationId: team, userId: await id(person), role });
    await person.auth("/organization/set-active", { organizationId: team });
    return person;
  };
  beforeEach(async () => {
    owner = await someone();
    team = await owner.makeTeam();
  });

  it("shows invitation links to who may invite, and to nobody else", async () => {
    const { body: invited } = await owner.auth("/organization/invite-member", { email: "x@example.com", role: "member" });
    const link = `http://localhost:3000/invite/${invited.id}`;
    for (const person of [owner, await join("admin")]) {
      expect((await person.call(TEAM)).body.pending).toMatchObject([{ email: "x@example.com", role: "member", link }]);
    }
    const seen = (await (await join("member")).call(TEAM)).body;
    expect(seen).toMatchObject({ role: "member", isOwner: false, pending: [] });
    expect(JSON.stringify(seen)).not.toContain(invited.id);
    expect(seen.members).toHaveLength(3);
  });

  it("refuses a switch of mode that names none", async () => {
    expect((await owner.call(MODE, { body: null })).status).toBe(400);
  });

  it("shuts a removed member out at once", async () => {
    const person = await join("admin");
    expect((await person.call(PAGE_DATA)).status).toBe(200);
    await owner.auth("/organization/remove-member", { memberIdOrEmail: person.email });
    expect((await person.call(PAGE_DATA)).status).toBe(403);
    expect((await person.call(TEAM)).status).toBe(403);
    expect((await person.auth("/organization/set-active", { organizationId: team })).status).toBe(403);
  });

  describe("deleting an account", () => {
    const remove = (person: Person, confirmEmail = person.email) =>
      person.call(DELETE_ACCOUNT, { body: { confirmEmail } });
    const exists = async (person: Person) =>
      (await db.select().from(user).where(eq(user.email, person.email))).length === 1;

    it("works, ends its sessions and tells every team", async () => {
      const person = await join("member");
      const userId = await id(person);
      expect((await remove(person, "other@example.com")).status).toBe(400);
      expect((await remove(person, person.email.toUpperCase())).status).toBe(200);
      expect(await exists(person)).toBe(false);
      expect(await person.session()).toBeNull();
      const log = await db
        .select()
        .from(auditLogs)
        .where(and(eq(auditLogs.organizationId, team), eq(auditLogs.action, "user.deleted")));
      expect(log.map((l) => l.resourceId)).toEqual([userId]);
    });

    it("is refused to the only owner, by name of the team", async () => {
      const refused = await remove(owner);
      expect(refused.status).toBe(409);
      expect(refused.body.error.message).toContain("Team");
      expect(await exists(owner)).toBe(true);
    });

    it("leaves one owner when two of them go at once", async () => {
      for (let i = 0; i < 5; i++) {
        const a = await someone();
        team = await a.makeTeam();
        const b = await join("owner");
        const answers = await Promise.all([remove(a), remove(b)]);
        expect(answers.map((x) => x.status).sort()).toEqual([200, 409]);
      }
    });
  });

  it("gets back in with the link the operator makes", async () => {
    const run = (...args: string[]) =>
      promisify(execFile)(process.execPath, ["../../packages/db/scripts/reset-link.mjs", ...args], {
        env: { ...process.env, BETTER_AUTH_URL: "http://localhost:3000/" },
      });
    await expect(run("nobody@example.com")).rejects.toThrow("no account");
    const { stdout } = await run(owner.email.toUpperCase());
    expect(stdout).toContain("http://localhost:3000/reset-password?token=");
    const token = new URL(stdout.trim()).searchParams.get("token");
    const newPassword = "a new long password";
    expect((await owner.auth("/reset-password", { token, newPassword })).status).toBe(200);
    expect((await owner.signIn(newPassword)).status).toBe(200);
  });
});
