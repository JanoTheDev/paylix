import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { promisify } from "node:util";
import { auditLogs, invitation, member, user } from "@paylix/db/schema";
import { and, eq } from "drizzle-orm";
import { beforeEach, describe, expect, it } from "vitest";
import { PASSWORD, Person, TEST_DB, age, db, someone } from "./accounts-setup";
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

  it("lists only invitations that still work, and an owner's only to owners", async () => {
    const asked = async (role: string) =>
      (await owner.auth("/organization/invite-member", { email: new Person().email, role })).body.id as string;
    const [works, expired, forOwner] = [await asked("member"), await asked("member"), await asked("owner")];
    await db.update(invitation).set({ expiresAt: new Date(0) }).where(eq(invitation.id, expired));
    const seen = async (person: Person) =>
      (await person.call(TEAM)).body.pending.map((p: { id: string }) => p.id).sort();
    expect(await seen(owner)).toEqual([works, forOwner].sort());
    expect(await seen(await join("admin"))).toEqual([works]);
  });

  it("keeps the link of an admin's invitation from a borrowed old session", async () => {
    const email = new Person().email;
    const { body } = await owner.auth("/organization/invite-member", { email, role: "admin" });
    await age(owner);
    const seen = (await owner.call(TEAM)).body;
    expect(seen.pending).toMatchObject([{ email, id: null, link: null }]);
    for (const path of ["/organization/list-invitations", "/organization/get-full-organization"]) {
      expect(JSON.stringify((await owner.auth(path)).body)).not.toContain(body.id);
    }
    const again = await owner.auth("/organization/invite-member", { email, role: "member", resend: true });
    expect(JSON.stringify(again.body)).not.toContain(body.id);
  });

  it("asks for the password before somebody gets more power, unless you just signed in", async () => {
    const other = await join("member");
    const [row] = await db.select().from(member).where(eq(member.userId, await id(other)));
    await age(owner);
    const invite = (role: unknown, extra = {}) =>
      owner.auth("/organization/invite-member", { email: new Person().email, role, ...extra });
    const raise = (extra = {}) =>
      owner.auth("/organization/update-member-role", { memberId: row.id, role: "admin", ...extra });
    for (const role of ["admin", "owner", ["member", "admin"], "member,admin"]) {
      expect(await invite(role)).toMatchObject({ status: 403, body: { code: "password_required" } });
    }
    expect(await raise()).toMatchObject({ status: 403, body: { code: "password_required" } });
    expect(await raise({ currentPassword: "wrong" })).toMatchObject({ status: 403, body: { code: "wrong_password" } });
    expect((await invite("member")).status).toBe(200);
    expect((await invite("admin", { currentPassword: PASSWORD })).status).toBe(200);
    expect((await raise({ currentPassword: PASSWORD })).status).toBe(200);
  });

  it("refuses a switch of mode that names none", async () => {
    expect((await owner.call(MODE, { body: null })).status).toBe(400);
  });

  it("does not delete an account for a request with an API key next to the cookie", async () => {
    const person = await someone();
    const res = await person.call(DELETE_ACCOUNT, {
      body: { confirmEmail: person.email },
      headers: { authorization: "Bearer sk_test_x" },
    });
    expect(res.status).toBe(401);
    expect(await db.select().from(user).where(eq(user.email, person.email))).toHaveLength(1);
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
