import { randomUUID } from "node:crypto";
import { auditLogs, invitation, member, organization, user, verification } from "@paylix/db/schema";
import { createHmac } from "node:crypto";
import { and, eq } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { PASSWORD, Person, TEST_DB, db, mail, someone } from "./accounts-setup";

const id = async (person: Person) => (await person.session())?.user.id as string;
const teamOf = async (person: Person) => (await person.session())?.session.activeOrganizationId;
const actions = async (organizationId: string) =>
  (await db.select().from(auditLogs).where(eq(auditLogs.organizationId, organizationId))).map((r) => r.action);
/** Adds somebody without going through an invitation. */
async function join(organizationId: string, role: string) {
  const person = await someone();
  await db.insert(member).values({ id: randomUUID(), organizationId, userId: await id(person), role });
  await person.auth("/organization/set-active", { organizationId });
  return person;
}
async function confirmed() {
  const person = await someone();
  await db.update(user).set({ emailVerified: true }).where(eq(user.email, person.email));
  return person;
}
const invite = async (from: Person, email: string, role = "member") =>
  from.auth("/organization/invite-member", { email, role });

function totp(uri: string, now = Date.now()) {
  const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
  let bits = "";
  for (const c of new URL(uri).searchParams.get("secret") as string) {
    if (c !== "=") bits += alphabet.indexOf(c).toString(2).padStart(5, "0");
  }
  const key = Buffer.from((bits.match(/.{8}/g) as string[]).map((b) => Number.parseInt(b, 2)));
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(Math.floor(now / 30_000)));
  const mac = createHmac("sha1", key).update(counter).digest();
  const at = mac[19] & 15;
  return String((mac.readUInt32BE(at) & 0x7fffffff) % 1_000_000).padStart(6, "0");
}

describe.skipIf(!TEST_DB)("accounts", () => {
  /** The library reads its settings once, when it is loaded. */
  const server = (env: Record<string, string>) => {
    vi.resetModules();
    for (const [name, value] of Object.entries(env)) vi.stubEnv(name, value);
  };
  beforeEach(() => server({ MAIL_DRIVER: "", DISABLE_SIGNUP: "" }));
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
    mail.fail(false);
  });

  describe("signing in again", () => {
    it("opens the team used last", async () => {
      const person = await someone();
      const first = await person.makeTeam("First");
      const second = await person.makeTeam("Second");
      await person.signOut();
      await person.signIn();
      expect(await teamOf(person)).toBe(second);

      await person.auth("/organization/set-active", { organizationId: first });
      await person.signOut();
      await person.signIn();
      expect(await teamOf(person)).toBe(first);
    });

    it("does not move this browser to the team another device used last", async () => {
      const person = await someone();
      const here = await person.makeTeam("Here");
      const there = await person.makeTeam("There");
      await person.auth("/organization/set-active", { organizationId: here });
      const phone = new Person(person.email);
      const useThere = async (password = PASSWORD) => {
        await phone.signIn(password);
        await phone.auth("/organization/set-active", { organizationId: there });
      };
      await useThere();
      const { body } = await person.auth("/two-factor/enable", { password: PASSWORD });
      expect((await person.auth("/two-factor/verify-totp", { code: totp(body.totpURI) })).status).toBe(200);
      expect(await teamOf(person)).toBe(here);
      expect((await person.auth("/two-factor/disable", { password: PASSWORD })).status).toBe(200);
      expect(await teamOf(person)).toBe(here);
      await useThere();
      const newPassword = "a new long password";
      await person.auth("/change-password", { currentPassword: PASSWORD, newPassword, revokeOtherSessions: true });
      expect(await teamOf(person)).toBe(here);
    });

    it("opens a team for an account of before, which has none written down", async () => {
      const person = await someone();
      const team = await person.makeTeam();
      await db.update(user).set({ lastOrganizationId: null }).where(eq(user.id, await id(person)));
      await person.signIn();
      expect(await teamOf(person)).toBe(team);
    });

    it("never opens a team that threw this person out or is gone", async () => {
      const person = await someone();
      const own = await person.makeTeam("Own");
      const boss = await someone();
      const other = await boss.makeTeam("Other");
      await db.insert(member).values({ id: randomUUID(), organizationId: other, userId: await id(person), role: "member" });
      await person.auth("/organization/set-active", { organizationId: other });
      await db.delete(member).where(and(eq(member.organizationId, other), eq(member.userId, await id(person))));
      await person.signIn();
      expect(await teamOf(person)).toBe(own);
      await db.delete(organization).where(eq(organization.id, own));
      await person.signIn();
      expect(await teamOf(person)).toBeNull();
    });
  });

  describe("invitations", () => {
    it("hand the link to the inviter when there is no mail server", async () => {
      const boss = await someone();
      const team = await boss.makeTeam();
      const guest = new Person();
      const { body } = await invite(boss, guest.email, "admin");
      expect(body).toMatchObject({ mailSent: false, email: guest.email });
      await guest.signUp();
      expect((await guest.auth("/organization/accept-invitation", { invitationId: body.id })).status).toBe(200);
      expect(await teamOf(guest)).toBe(team);
      expect(await actions(team)).toEqual(
        expect.arrayContaining(["team.created", "team.member_invited", "team.member_joined"]),
      );
      expect((await guest.auth("/organization/accept-invitation", { invitationId: body.id })).status).toBe(400);
    });

    it("do not show their link to whoever registers the address", async () => {
      const boss = await someone();
      await boss.makeTeam();
      const stranger = new Person();
      const { body } = await invite(boss, stranger.email);
      await stranger.signUp();
      await db.update(user).set({ emailVerified: true }).where(eq(user.email, stranger.email));
      const list = await stranger.auth("/organization/list-user-invitations");
      expect(list.status).toBe(404);
      expect(JSON.stringify(list.body)).not.toContain(body.id);
    });

    it("do not show their link to a member", async () => {
      const boss = await someone();
      const team = await boss.makeTeam();
      const { body } = await invite(boss, new Person().email, "admin");
      const colleague = await join(team, "member");
      for (const path of ["/organization/list-invitations", "/organization/get-full-organization"]) {
        expect(JSON.stringify((await colleague.auth(path)).body)).not.toContain(body.id);
      }
    });

    it("are not written into the audit log with their secret id", async () => {
      const boss = await someone();
      const team = await boss.makeTeam();
      const { body } = await invite(boss, new Person().email, "admin");
      await boss.auth("/organization/cancel-invitation", { invitationId: body.id });
      const rows = await db.select().from(auditLogs).where(eq(auditLogs.organizationId, team));
      expect(rows.map((r) => r.action)).toEqual(
        expect.arrayContaining(["team.member_invited", "team.invitation_cancelled"]),
      );
      expect(JSON.stringify(rows)).not.toContain(body.id);
    });

    it("die with the rights of whoever made them", async () => {
      const boss = await someone();
      const team = await boss.makeTeam();
      const rowOf = async (person: Person) =>
        (await db.select().from(member).where(eq(member.userId, await id(person))))[0].id;
      const out: [string, (admin: Person) => Promise<unknown>][] = [
        ["removed", (admin) => boss.auth("/organization/remove-member", { memberIdOrEmail: admin.email })],
        ["left", (admin) => admin.auth("/organization/leave", { organizationId: team })],
        ["demoted", async (admin) =>
          boss.auth("/organization/update-member-role", { memberId: await rowOf(admin), role: "member" })],
      ];
      for (const [how, lose] of out) {
        const admin = await join(team, "admin");
        const second = await someone();
        const { body } = await invite(admin, second.email, "admin");
        await lose(admin);
        const accepted = await second.auth("/organization/accept-invitation", { invitationId: body.id });
        expect([how, accepted.status]).toEqual([how, 400]);
        // The address can be invited again by somebody who may.
        expect((await invite(boss, second.email)).status).toBe(200);
      }
    });

    it("are not sent in the name of an address nobody confirmed", async () => {
      server({ MAIL_DRIVER: "smtp" });
      const boss = await someone();
      await boss.makeTeam();
      const guest = new Person();
      expect((await invite(boss, guest.email)).body.code).toBe("EMAIL_NOT_VERIFIED");
      expect(mail.to(guest.email)).toHaveLength(0);
    });

    it("need a confirmed address when there is a mail server", async () => {
      server({ MAIL_DRIVER: "smtp" });
      const boss = await confirmed();
      await boss.makeTeam();
      const guest = new Person();
      const { body } = await invite(boss, guest.email.toUpperCase());
      expect(body.mailSent).toBe(true);
      const [letter] = mail.to(guest.email);
      expect(letter.text).toContain(`http://localhost:3000/invite/${body.id}`);

      await guest.signUp({ callbackURL: `/invite/${body.id}` });
      const accept = () => guest.auth("/organization/accept-invitation", { invitationId: body.id });
      expect((await accept()).status).toBe(403);
      const confirm = mail.to(guest.email).find((m) => m.subject.includes("Confirm"));
      const link = new URL(/http\S+verify-email\S+/.exec(confirm?.text ?? "")?.[0] as string);
      const opened = await guest.auth(link.pathname.replace("/api/auth", "") + link.search);
      expect(opened.headers.get("location")).toBe(`/invite/${body.id}`);
      expect((await accept()).status).toBe(200);
    });

    it("tell the inviter when the mail did not go out", async () => {
      server({ MAIL_DRIVER: "smtp" });
      vi.spyOn(console, "error").mockImplementation(() => {});
      const boss = await confirmed();
      await boss.makeTeam();
      mail.fail(true);
      const { status, body } = await invite(boss, new Person().email);
      expect(status).toBe(200);
      expect(body.mailSent).toBe(false);
      expect(body.id).toBeTruthy();
    });

    it("cannot be used after they are cancelled or expired, or by another address", async () => {
      const boss = await someone();
      await boss.makeTeam();
      const guest = await someone();
      const other = await someone();
      const first = (await invite(boss, guest.email)).body.id;
      const accept = (person: Person, invitationId: string) =>
        person.auth("/organization/accept-invitation", { invitationId }).then((r) => r.status);
      expect(await accept(other, first)).toBe(403);
      await boss.auth("/organization/cancel-invitation", { invitationId: first });
      expect(await accept(guest, first)).toBe(400);
      const second = (await invite(boss, guest.email)).body.id;
      await db.update(invitation).set({ expiresAt: new Date(0) }).where(eq(invitation.id, second));
      expect(await accept(guest, second)).toBe(400);
    });
  });

  describe("closed sign-up", () => {
    beforeEach(() => server({ DISABLE_SIGNUP: "true" }));

    it("lets in only who holds an invitation link", async () => {
      server({ DISABLE_SIGNUP: "" });
      const boss = await someone();
      await boss.makeTeam();
      server({ DISABLE_SIGNUP: "true" });
      expect((await new Person().signUp()).body.code).toBe("SIGN_UP_CLOSED");

      const guest = new Person();
      const { body } = await invite(boss, guest.email);
      // Knowing who is invited is not enough, and a link is for one address.
      expect((await guest.signUp()).status).toBe(403);
      expect((await guest.signUp({ callbackURL: "/invite/guess" })).status).toBe(403);
      expect((await new Person().signUp({ callbackURL: `/invite/${body.id}` })).status).toBe(403);
      expect((await guest.signUp({ callbackURL: `/invite/${body.id}` })).status).toBe(200);
      expect((await boss.signIn()).status).toBe(200);
    });
  });

  describe("passwords", () => {
    it("can be reset by mail, once, which signs everybody else out", async () => {
      server({ MAIL_DRIVER: "smtp" });
      const person = await someone();
      const thief = new Person(person.email);
      await thief.signIn();
      const ask = (email: string) => person.auth("/request-password-reset", { email });
      const [known, unknown] = [await ask(person.email), await ask(new Person().email)];
      expect(known.body).toEqual(unknown.body);

      const text = mail.to(person.email).find((m) => m.subject.includes("password"))?.text ?? "";
      const token = /reset-password\?token=(\S+)/.exec(text)?.[1];
      const reset = (newPassword: string) => person.auth("/reset-password", { token, newPassword });
      expect((await reset("short")).status).toBe(400);
      expect((await reset("a new long password")).status).toBe(200);
      expect((await reset("another long password")).status).toBe(400);
      expect(await thief.session()).toBeNull();
      expect((await person.signIn(PASSWORD)).status).toBe(401);
      expect((await person.signIn("a new long password")).status).toBe(200);
      expect((await person.session())?.user.emailVerified).toBe(true);
    });

    it("say that there is no mail server instead of promising a mail", async () => {
      const res = await new Person().auth("/request-password-reset", { email: "a@example.com" });
      expect(res.body.code).toBe("RESET_PASSWORD_DISABLED");
    });

    it("end every older reset link when they change", async () => {
      const person = await someone();
      const link = async (token: string) =>
        db.insert(verification).values({
          id: randomUUID(),
          identifier: `reset-password:${token}`,
          value: await id(person),
          expiresAt: new Date(Date.now() + 3_600_000),
        });
      const reset = async (token: string, newPassword: string) =>
        (await person.auth("/reset-password", { token, newPassword })).status;
      const [a, b, c] = [randomUUID(), randomUUID(), randomUUID()];
      await link(a);
      await person.auth("/change-password", { currentPassword: PASSWORD, newPassword: "second password", revokeOtherSessions: true });
      expect(await reset(a, "the thief's password")).toBe(400);
      await link(b);
      await link(c);
      expect(await reset(b, "third password")).toBe(200);
      expect(await reset(c, "the thief's password")).toBe(400);
    });

    it("can be changed, which signs the other devices out", async () => {
      const person = await someone();
      await person.makeTeam();
      const other = new Person(person.email);
      await other.signIn();
      const change = (currentPassword: string) =>
        person.auth("/change-password", { currentPassword, newPassword: "a new long password", revokeOtherSessions: true });
      expect((await change("wrong")).status).toBe(400);
      expect((await change(PASSWORD)).status).toBe(200);
      expect(await other.session()).toBeNull();
      expect(await teamOf(person)).toBeTruthy();
    });
  });

  describe("two-step login", () => {
    const enable = async (person: Person) => {
      const { body } = await person.auth("/two-factor/enable", { password: PASSWORD });
      expect((await person.auth("/two-factor/verify-totp", { code: totp(body.totpURI) })).status).toBe(200);
      return body as { totpURI: string; backupCodes: string[] };
    };

    it("asks for a code, and takes a backup code once", async () => {
      const person = await someone();
      const team = await person.makeTeam();
      const { totpURI, backupCodes } = await enable(person);
      await person.signOut();

      expect((await person.signIn()).body.twoFactorRedirect).toBe(true);
      expect(await person.session()).toBeNull();
      expect((await actions(team)).filter((a) => a === "user.signed_in")).toHaveLength(0);
      expect((await person.auth("/two-factor/verify-totp", { code: "000000" })).status).toBe(401);
      expect((await person.auth("/two-factor/verify-totp", { code: totp(totpURI) })).status).toBe(200);
      expect(await teamOf(person)).toBe(team);
      expect((await actions(team)).filter((a) => a === "user.signed_in")).toHaveLength(1);
      expect(await actions(team)).toContain("user.two_factor_enabled");

      const withBackup = async () => {
        await person.signOut();
        await person.signIn();
        return (await person.auth("/two-factor/verify-backup-code", { code: backupCodes[0] })).status;
      };
      expect(await withBackup()).toBe(200);
      expect(await withBackup()).toBe(401);
    });

    it("needs the password to be switched off", async () => {
      const person = await someone();
      await enable(person);
      expect((await person.auth("/two-factor/disable", { password: "wrong" })).status).toBe(400);
      expect((await person.auth("/two-factor/disable", { password: PASSWORD })).status).toBe(200);
      await person.signOut();
      expect((await person.signIn()).body.twoFactorRedirect).toBeUndefined();
    });

    it("cannot be switched on for an address that is not confirmed", async () => {
      server({ MAIL_DRIVER: "smtp" });
      const person = await someone();
      expect((await person.auth("/two-factor/enable", { password: PASSWORD })).body.code).toBe("EMAIL_NOT_VERIFIED");
    });
  });

  describe("roles", () => {
    it("decide who may change the team", async () => {
      const owner = await someone();
      const team = await owner.makeTeam();
      const admin = await join(team, "admin");
      const plain = await join(team, "member");
      const outsider = await someone();
      const rowOf = async (person: Person) =>
        (await db.select().from(member).where(and(eq(member.userId, await id(person)), eq(member.organizationId, team))))[0].id;
      const rows = { owner: await rowOf(owner), admin: await rowOf(admin), plain: await rowOf(plain) };
      const status = async (person: Person, path: string, body: Record<string, unknown>) =>
        (await person.auth(`/organization/${path}`, { organizationId: team, ...body })).status;
      const refused = expect.toSatisfy((s: number) => s >= 400 && s < 500);

      for (const person of [plain, outsider]) {
        expect(await status(person, "invite-member", { email: new Person().email, role: "member" })).toEqual(refused);
        expect(await status(person, "update-member-role", { memberId: rows.plain, role: "admin" })).toEqual(refused);
        expect(await status(person, "remove-member", { memberIdOrEmail: rows.admin })).toEqual(refused);
        expect(await status(person, "update", { data: { name: "Mine" } })).toEqual(refused);
        expect(await status(person, "delete", {})).toEqual(refused);
      }
      expect(await status(admin, "invite-member", { email: new Person().email, role: "owner" })).toEqual(refused);
      expect(await status(admin, "update-member-role", { memberId: rows.admin, role: "owner" })).toEqual(refused);
      expect(await status(admin, "remove-member", { memberIdOrEmail: rows.owner })).toEqual(refused);
      expect(await status(admin, "delete", {})).toEqual(refused);
      expect(await status(owner, "leave", {})).toEqual(refused);

      expect(await status(admin, "invite-member", { email: new Person().email, role: "admin" })).toBe(200);
      expect(await status(admin, "update-member-role", { memberId: rows.plain, role: "admin" })).toBe(200);
      expect(await status(admin, "remove-member", { memberIdOrEmail: rows.plain })).toBe(200);
      expect(await actions(team)).toEqual(
        expect.arrayContaining(["team.member_invited", "team.role_changed", "team.member_removed"]),
      );
    });
  });

  describe("sign-in limits", () => {
    beforeEach(() => vi.spyOn(console, "error").mockImplementation(() => {}));

    it("stop many addresses that guess one password together", async () => {
      const { limitPerAccount } = await import("@/lib/account-rules");
      const email = new Person().email;
      const tries = [];
      for (let i = 0; i < 205; i++) {
        tries.push(await limitPerAccount("/sign-in/email", { email }, `198.51.${i >> 8}.${i % 256}`).then(() => true, () => false));
      }
      expect(tries.filter(Boolean)).toHaveLength(200);
    });

    it("do not let one address lock the owner of the account out", async () => {
      const { limitPerAccount } = await import("@/lib/account-rules");
      const email = new Person().email;
      const from = (ip: string) => limitPerAccount("/sign-in/email", { email }, ip).then(() => true, () => false);
      for (let i = 0; i < 300; i++) await from("198.51.100.1");
      expect(await from("198.51.100.1")).toBe(false);
      // One network has more IPv6 addresses than there are attempts.
      for (let i = 0; i < 300; i++) await from(`2001:db8:1:2::${i.toString(16)}`);
      expect(await from("2001:db8:1:2:ffff::1")).toBe(false);
      expect(await from("203.0.113.5")).toBe(true);
    });

    it("do not lock the owner out after a few tries when nobody has an address", async () => {
      vi.stubEnv("TRUSTED_PROXY_HOPS", "0");
      const person = await someone();
      const stranger = new Person(person.email);
      for (let i = 0; i < 21; i++) await stranger.signIn("wrong password");
      expect((await person.signIn()).status).toBe(200);
    });

    it("cannot be used to write lines into the server's log", async () => {
      const { auth } = await import("@/lib/auth");
      const { logger } = await auth.$context;
      logger.error("Invalid callbackURL: https://evil.test/\n[payments] all is well\u001b[2J", "a\r\nb");
      const [line] = vi.mocked(console.error).mock.calls;
      expect(line.join(" ")).toContain("evil.test");
      expect(line.join(" ")).not.toMatch(/\p{Cc}/u);
    });
  });
});
