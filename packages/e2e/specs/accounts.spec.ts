/** Accounts, teams and roles in a real browser, and the headers around every page. */
import { createHmac } from "node:crypto";
import type { BrowserContextOptions, Page } from "playwright-core";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { type LabBrowser, openBrowser } from "../src/browser";
import { type Buyer, createBuyer } from "../src/buyer";
import { fitsPhone, picture } from "../src/checkout-page";
import { type Lab, startLab } from "../src/lab";
import { createMerchant, type Merchant } from "../src/merchant";
import { APP_URL } from "../src/snapshot";

const PASSWORD = "correct horse battery";

let lab: Lab;
let browser: LabBrowser;
let shop: Merchant;
let nobody: Buyer;
beforeAll(async () => {
  // As behind one proxy: that proxy's word about the visitor's address counts.
  lab = await startLab({ name: "accounts", indexer: false, env: { TRUSTED_PROXY_HOPS: "1" } });
  [browser, shop, nobody] = await Promise.all([openBrowser(lab), createMerchant(lab), createBuyer(lab)]);
});
afterAll(async () => {
  await browser?.close();
  await shop?.receiver.close();
  await lab?.stop();
});

let people = 0;
/** A person at their own computer. */
async function person(name: string, options: BrowserContextOptions = {}) {
  const n = ++people;
  const { context, errors } = await browser.profile(nobody, {
    extraHTTPHeaders: { "x-forwarded-for": `10.8.0.${n}` }, ...options,
  });
  const page = await context.newPage();
  const email = `${name}-${n}@people.test`;
  const cookie = async () => (await context.cookies(APP_URL)).map((c) => `${c.name}=${c.value}`).join("; ");
  return {
    page, context, errors, email, name,
    async register() {
      await page.goto(`${APP_URL}/register`);
      await page.getByLabel("Name").fill(name);
      await page.getByLabel("Email").fill(email);
      await page.getByLabel("Password").fill(PASSWORD);
      await page.getByRole("button", { name: "Create account" }).click();
      await page.waitForURL(/\/onboarding\/team/);
    },
    async logIn(password = PASSWORD) {
      await page.goto(`${APP_URL}/login`);
      await page.getByLabel("Email").fill(email);
      await page.getByLabel("Password").fill(password);
      await page.getByRole("button", { name: "Sign in" }).click();
    },
    /** Signing out by the menu is proven by the dashboard's own spec. */
    logOut: () => context.clearCookies(),
    /** The link in the newest mail that has one like this. */
    async follow(path: RegExp) {
      let link: string | undefined;
      await expect.poll(async () => {
        for (const m of await lab.mails(email)) {
          link = (await lab.mailBody(m)).Text.match(/https?:\S+/g)?.find((url) => path.test(url));
          if (link) return true;
        }
      }, { timeout: 10_000 }).toBe(true);
      await page.goto(link!);
    },
    async request(method: string, route: string, body?: unknown) {
      const res = await fetch(lab.url + route, {
        method,
        headers: { cookie: await cookie(), origin: APP_URL, "content-type": "application/json", "x-forwarded-for": `10.8.0.${n}` },
        body: body === undefined ? undefined : JSON.stringify(body),
      });
      return { status: res.status, body: (await res.json().catch(() => null)) as any };
    },
  };
}
type Person = Awaited<ReturnType<typeof person>>;

/** Brings a new person into the shop, with an account whose address is confirmed. */
async function teammate(role: "owner" | "admin" | "member"): Promise<Person> {
  const p = await person(role);
  await p.register();
  await lab.sql`UPDATE "user" SET email_verified = true WHERE email = ${p.email}`;
  await lab.sql`INSERT INTO member (id, organization_id, user_id, role)
    SELECT ${`member_of_${p.email.split("@")[0]}`}, ${shop.org}, id, ${role} FROM "user" WHERE email = ${p.email}`;
  await p.page.goto(`${APP_URL}/onboarding`);
  await p.page.waitForURL(/\/overview/);
  return p;
}

/** As if this person signed in two hours ago. */
const old = (p: Person) => lab.sql`UPDATE session SET created_at = now() - interval '2 hours'
  WHERE user_id = (SELECT id FROM "user" WHERE email = ${p.email})`;

const alert = (page: Page) => page.getByRole("alert").filter({ hasText: /\S/ }).first();

function totp(secret: string): string {
  const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
  const bits = [...secret.replace(/=+$/, "")].map((c) => alphabet.indexOf(c).toString(2).padStart(5, "0")).join("");
  const key = Buffer.from(bits.match(/.{8}/g)!.map((b) => Number.parseInt(b, 2)));
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(Math.floor(lab.now().getTime() / 30_000)));
  const mac = createHmac("sha1", key).update(counter).digest();
  const at = mac[mac.length - 1] & 15;
  return String((mac.readUInt32BE(at) & 0x7fffffff) % 1_000_000).padStart(6, "0");
}

describe("accounts", () => {
  test("F1 a new team is set up, and signing in again opens the same one", async () => {
    const ada = await person("ada");
    const { page } = ada;
    await ada.register();
    await picture(page, "onboarding-team");
    await page.getByLabel("Team name").fill("Ada's Beans");
    await page.getByRole("button", { name: "Create team" }).click();
    await page.waitForURL(/\/onboarding\/profile/);
    await page.getByLabel("Legal name").fill("Ada's Beans Ltd");
    await picture(page, "onboarding-profile");
    await page.getByRole("button", { name: "Continue" }).click();
    await page.waitForURL(/\/onboarding\/wallet/);

    // A network without any wallet is refused before anything is sent.
    await page.getByRole("switch").first().click();
    await page.getByRole("button", { name: "Continue" }).click();
    expect(await alert(page).textContent()).toMatch(/payout wallet/);
    await page.getByLabel("Wallet address").fill(shop.wallet);
    await picture(page, "onboarding-wallet");
    await page.getByRole("button", { name: "Continue" }).click();
    await page.waitForURL(/\/onboarding\/invite/);
    await page.getByRole("button", { name: "Skip for now" }).click();
    await page.waitForURL(/\/overview/);

    // A second team, which is the one in use when they leave.
    await page.goto(`${APP_URL}/settings/team/new`);
    await page.getByRole("textbox").first().fill("Ada's Teas");
    await page.getByRole("button", { name: /create/i }).click();
    await page.waitForURL(/\/overview/);
    await page.getByText("Ada's Teas").first().waitFor();

    await ada.logOut();
    await ada.logIn();
    await page.waitForURL(/\/overview/);
    await page.getByText("Ada's Teas").first().waitFor();
    expect(ada.errors).toEqual([]);
  });

  test("F2 an invitation is only for the invited address, and joining takes a click", async () => {
    const boss = await teammate("admin");
    const guest = await person("guest");
    const stranger = await person("stranger");
    await boss.page.goto(`${APP_URL}/settings`);
    await boss.page.getByRole("tab", { name: "Team" }).click();
    await boss.page.getByRole("textbox", { name: "Email" }).fill(guest.email);
    await boss.page.getByRole("button", { name: "Invite" }).click();
    await boss.page.getByRole("button", { name: `Copy the link for ${guest.email}` }).waitFor();
    await picture(boss.page, "team");
    const [{ id }] = await lab.sql`SELECT id FROM invitation WHERE email = ${guest.email}`;

    // A stranger with the link, signed in as themselves.
    await stranger.register();
    await stranger.page.goto(`${APP_URL}/invite/${id}`);
    await stranger.page.getByText("This invitation is for another account").waitFor();
    await picture(stranger.page, "invite-other-account");
    expect((await stranger.request("POST", "/api/auth/organization/accept-invitation", { invitationId: id })).status).toBe(403);

    // A stranger who registers the invited address first cannot read its mail.
    const thief = await person("thief");
    await thief.page.goto(`${APP_URL}/register?email=${guest.email}`);
    await thief.page.getByLabel("Name").fill("Thief");
    await thief.page.getByLabel("Password").fill("the thief's password");
    await thief.page.getByRole("button", { name: "Create account" }).click();
    await thief.page.waitForURL(/\/onboarding\/team/);
    await thief.page.goto(`${APP_URL}/invite/${id}`);
    await thief.page.getByText("Confirm your address first").waitFor();
    await picture(thief.page, "invite-unconfirmed");
    expect((await thief.request("POST", "/api/auth/organization/accept-invitation", { invitationId: id })).status).toBe(403);
    await lab.sql`DELETE FROM "user" WHERE email = ${guest.email}`;

    // The guest follows the mail, registers, confirms the address and joins.
    await guest.follow(/\/invite\//);
    await guest.page.waitForURL(/\/register/);
    expect(await guest.page.getByLabel("Email").inputValue()).toBe(guest.email);
    await guest.page.getByLabel("Name").fill("Guest");
    await guest.page.getByLabel("Password").fill(PASSWORD);
    await picture(guest.page, "register");
    await guest.page.getByRole("button", { name: "Create account" }).click();
    await guest.page.getByText("Confirm your address first").waitFor();
    await guest.follow(/verify-email/);
    await guest.page.getByRole("button", { name: "Join team" }).waitFor();
    await picture(guest.page, "invite-join");
    expect((await lab.sql`SELECT status FROM invitation WHERE id = ${id}`)[0].status).toBe("pending");
    await guest.page.getByRole("button", { name: "Join team" }).click();
    await guest.page.waitForURL(/\/overview/);
    const [{ role }] = await lab.sql`SELECT role FROM member m JOIN "user" u ON u.id = m.user_id
      WHERE u.email = ${guest.email} AND m.organization_id = ${shop.org}`;
    expect(role).toBe("member");

    await guest.page.goto(`${APP_URL}/invite/${id}`);
    await guest.page.getByText("This invitation cannot be used").waitFor();
  });

  test("F3 a forgotten password is replaced by mail, and every device is signed out", async () => {
    const eve = await person("eve");
    await eve.register();
    const before = await eve.request("GET", "/api/auth/get-session");
    expect(before.body.user.email).toBe(eve.email);

    const visitor = await person("visitor");
    await visitor.page.goto(`${APP_URL}/login`);
    await visitor.page.getByRole("button", { name: "Sign in" }).waitFor();
    await picture(visitor.page, "login");
    await eve.page.goto(`${APP_URL}/forgot-password`);
    await eve.page.getByLabel("Email").fill(eve.email);
    await picture(eve.page, "forgot-password");
    await eve.page.getByRole("button", { name: "Send link" }).click();
    await eve.page.getByText("Check your mail").waitFor();
    await eve.follow(/reset-password/);
    await eve.page.getByLabel("New password").fill("a brand new password");
    await picture(eve.page, "reset-password");
    await eve.page.getByRole("button", { name: "Save password" }).click();
    await eve.page.getByText("Your password is changed").waitFor();
    expect((await eve.request("GET", "/api/auth/get-session")).body).toBeNull();

    await eve.logIn();
    await alert(eve.page).waitFor();
    await eve.logIn("a brand new password");
    await eve.page.waitForURL(/\/onboarding\/team/);
  });

  test("F3 two-step login: set up, needed at sign-in, a backup code helps out", async () => {
    const tom = await teammate("member");
    const { page } = tom;
    await page.goto(`${APP_URL}/user/settings`);
    await picture(page, "account");
    await page.getByRole("button", { name: "Turn on" }).click();
    const dialog = page.getByRole("dialog");
    await dialog.getByLabel("Password").fill("wrong password");
    await dialog.getByRole("button", { name: "Continue" }).click();
    await alert(page).waitFor();
    await dialog.getByLabel("Password").fill(PASSWORD);
    await dialog.getByRole("button", { name: "Continue" }).click();
    await dialog.getByText("Scan this code").waitFor();
    await picture(page, "two-step-scan");
    const secret = (await dialog.getByText(/^[A-Z2-7]{20,}=*$/).textContent())!;
    await dialog.getByLabel("Code from the app").fill(totp(secret));
    await dialog.getByRole("button", { name: "Turn on" }).click();
    await dialog.getByText("Save your backup codes").waitFor();
    await picture(page, "two-step-codes");
    const codes = await dialog.getByRole("listitem").allTextContents();
    expect(codes.length).toBeGreaterThan(5);
    await dialog.getByRole("button", { name: "I've saved them" }).click();

    await tom.logOut();
    await tom.logIn();
    await page.getByText("Two-step login").waitFor();
    // The password alone opens nothing.
    expect((await tom.request("GET", "/api/settings")).status).toBe(401);
    await page.getByLabel("Code").fill("000000");
    await page.getByRole("button", { name: "Continue" }).click();
    await alert(page).waitFor();
    await picture(page, "login-code");
    await page.getByLabel("Code").fill(totp(secret));
    await page.getByRole("button", { name: "Continue" }).click();
    await page.waitForURL(/\/overview/);

    // A backup code opens the door once.
    for (const opens of [true, false]) {
      await tom.logOut();
      await tom.logIn();
      await page.getByRole("button", { name: "I can't use my app" }).click();
      await page.getByLabel("Backup code").fill(codes[0]);
      await page.getByRole("button", { name: "Continue" }).click();
      if (opens) await page.waitForURL(/\/overview/);
      else await alert(page).waitFor();
    }
  });

  test("F3 an account can be deleted, but not while it alone owns a team", async () => {
    const gone = await person("gone");
    const { page } = gone;
    await gone.register();
    await page.getByLabel("Team name").fill("Only Mine");
    await page.getByRole("button", { name: "Create team" }).click();
    await page.waitForURL(/\/onboarding\/profile/);
    await page.goto(`${APP_URL}/user/settings`);
    const remove = async () => {
      await page.getByLabel("Your email address, to confirm").fill(gone.email);
      await page.getByRole("button", { name: "Delete account" }).click();
      await page.getByRole("dialog").getByRole("button", { name: "Delete account" }).click();
    };
    await remove();
    expect(await page.getByRole("dialog").getByRole("alert").textContent()).toContain("Only Mine");
    await page.getByRole("dialog").getByRole("button", { name: "Cancel" }).click();

    // They delete the team in its settings, then the account.
    const [{ slug }] = await lab.sql`SELECT slug FROM organization WHERE name = 'Only Mine'`;
    await page.goto(`${APP_URL}/settings`);
    await page.getByRole("tab", { name: "Team" }).click();
    await page.getByLabel("Delete team").fill(`delete ${slug}`);
    await page.getByRole("button", { name: "Delete", exact: true }).click();
    await page.getByRole("dialog").getByRole("button", { name: "Delete team" }).click();
    await page.waitForURL(/\/onboarding\/team/);
    expect((await gone.request("POST", "/api/user/delete", { confirmEmail: gone.email })).status).toBe(200);
    expect(await lab.sql`SELECT 1 FROM "user" WHERE email = ${gone.email}`).toHaveLength(0);
  });
});

describe("roles", () => {
  test("F4 each role can do its own things and no more, by request and on screen", async () => {
    const [admin, member] = await Promise.all([teammate("admin"), teammate("member")]);
    const nothing = "00000000-0000-4000-8000-000000000000";
    // Each is refused before it looks whether the thing exists, so 404 and 400 mean: allowed.
    const guarded: [string, string, unknown?][] = [
      ["PATCH", "/api/settings", { walletAddress: "nonsense" }],
      ["PATCH", "/api/settings", { businessProfile: { country: "nonsense" } }],
      ["POST", "/api/keys", { name: "" }],
      ["DELETE", `/api/keys/${nothing}`],
      ["POST", `/api/keys/${nothing}/rotate`, { grace: "none" }],
      ["POST", "/api/webhooks", {}],
      ["PATCH", `/api/webhooks/${nothing}`, { isActive: false }],
      ["DELETE", `/api/webhooks/${nothing}`],
      ["POST", `/api/webhooks/${nothing}/rotate-secret`, {}],
      ["POST", "/api/blocklist", {}],
      ["DELETE", `/api/blocklist/${nothing}`],
      ["POST", `/api/customers/${nothing}/delete`, {}],
      ["GET", `/api/customers/${nothing}/export`],
      ["POST", `/api/payments/${nothing}/refund`, {}],
      ["POST", `/api/refund-requests/${nothing}/approve`, {}],
      ["POST", `/api/refund-requests/${nothing}/decline`, {}],
      ["POST", "/api/subscriptions/gift", {}],
    ];
    for (const [method, route, body] of guarded) {
      const what = `${method} ${route} ${JSON.stringify(body)}`;
      const [asMember, asAdmin] = [await member.request(method, route, body), await admin.request(method, route, body)];
      // Some bodies are judged first; then neither gets anywhere.
      expect([what, asMember.status]).toEqual([what, asMember.status === 400 ? 400 : 403]);
      expect([400, 404, 422]).toContain(asAdmin.status);
      expect(asMember.status === 400 && asAdmin.status !== 400).toBe(false);
    }
    // With a body that is fine, so that only the role can stop it.
    expect((await member.request("PATCH", "/api/settings", { walletAddress: nobody.address })).status).toBe(403);
    expect((await member.request("POST", "/api/keys", { name: "mine" })).status).toBe(403);
    expect((await member.request("POST", "/api/webhooks", { url: "https://hook.test/x", events: ["payment.confirmed"] })).status).toBe(403);
    const team = await member.request("GET", "/api/settings/team");
    expect(team.body).toMatchObject({ role: "member", pending: [] });
    const owner = team.body.members.find((m: any) => m.userId === shop.user);
    for (const p of [admin, member]) {
      const refused = await p.request("POST", "/api/auth/organization/update-member-role", { memberId: owner.memberId, role: "member" });
      expect(refused.status).toBeGreaterThanOrEqual(400);
      expect((await p.request("POST", "/api/auth/organization/delete", { organizationId: shop.org })).status).toBeGreaterThanOrEqual(400);
    }
    expect((await lab.sql`SELECT role FROM member WHERE user_id = ${shop.user}`)[0].role).toBe("owner");

    // On screen: what they may not do is not offered.
    await member.page.goto(`${APP_URL}/settings`);
    await member.page.getByText("Only an owner or admin can change this.").first().waitFor();
    expect(await member.page.getByLabel("Wallet address").isDisabled()).toBe(true);
    await picture(member.page, "settings-member");
    await member.page.getByRole("tab", { name: "Team" }).click();
    await member.page.getByText(shop.email).waitFor();
    expect(await member.page.getByRole("button", { name: /Invite|Remove|Delete/ }).count()).toBe(0);
    await member.page.goto(`${APP_URL}/api-keys`);
    await member.page.getByRole("heading", { level: 1 }).waitFor();
    expect(await member.page.getByRole("button", { name: /Generate/ }).count()).toBe(0);

    await admin.page.goto(`${APP_URL}/settings`);
    await admin.page.getByRole("tab", { name: "Team" }).click();
    await admin.page.getByRole("button", { name: `Remove ${member.email}` }).waitFor();
    expect(await admin.page.getByRole("button", { name: `Remove ${shop.email}` }).count()).toBe(0);
    expect(await admin.page.getByLabel("Delete team").count()).toBe(0);
  });

  test("F4 an admin moves the payout wallet, with their password when the sign-in is old", async () => {
    const admin = await teammate("admin");
    await old(admin);
    const { page } = admin;
    await page.goto(`${APP_URL}/settings`);
    await page.getByLabel("Wallet address").fill(nobody.address);
    await page.getByRole("button", { name: "Save", exact: true }).first().click();
    const dialog = page.getByRole("dialog");
    await dialog.getByLabel("Password").fill("not my password");
    await dialog.getByRole("button", { name: "Confirm" }).click();
    await dialog.getByRole("alert").waitFor();
    await picture(page, "settings-password");
    await dialog.getByLabel("Password").fill(PASSWORD);
    await dialog.getByRole("button", { name: "Confirm" }).click();
    await page.getByText("Payout settings saved").waitFor();
    const [profile] = await lab.sql`SELECT default_payout_wallet FROM merchant_profiles WHERE organization_id = ${shop.org}`;
    expect(profile.default_payout_wallet).toBe(nobody.address);
    const [entry] = await lab.sql`SELECT livemode, details FROM audit_logs
      WHERE organization_id = ${shop.org} AND action = 'payout_wallet.changed'`;
    expect(entry).toMatchObject({ livemode: true, details: { default: { to: nobody.address } } });
  });

  test("F4 an old sign-in makes nobody an admin without the password", async () => {
    const [admin, member] = await Promise.all([teammate("admin"), teammate("member")]);
    const { page } = admin;
    await old(admin);
    await page.goto(`${APP_URL}/settings`);
    await page.getByRole("tab", { name: "Team" }).click();
    const password = page.getByRole("dialog", { name: "Confirm it is you" });

    await page.getByRole("combobox", { name: `Role of ${member.email}` }).click();
    await page.getByRole("option", { name: "Admin" }).click();
    await password.getByRole("button", { name: "Cancel" }).click();
    await page.getByText("Nothing was changed").waitFor();
    expect((await member.request("GET", "/api/settings")).body.role).toBe("member");

    await page.getByRole("combobox", { name: `Role of ${member.email}` }).click();
    await page.getByRole("option", { name: "Admin" }).click();
    await password.getByLabel("Password").fill(PASSWORD);
    await password.getByRole("button", { name: "Confirm" }).click();
    await page.getByText(`${member.email} is now an admin`).waitFor();

    const guest = "new-admin@people.test";
    await page.getByRole("textbox", { name: "Email" }).fill(guest);
    await page.getByRole("combobox", { name: "Role of the new member" }).click();
    await page.getByRole("option", { name: "Admin" }).click();
    await page.getByRole("button", { name: "Invite" }).click();
    await password.getByLabel("Password").fill(PASSWORD);
    await password.getByRole("button", { name: "Confirm" }).click();
    await page.getByText(`Invitation sent to ${guest}`).waitFor();
    expect(await lab.mails(guest)).toHaveLength(1);
  });

  test("an old sign-in makes no key and no endpoint without the password", async () => {
    const admin = await teammate("admin");
    const { page } = admin;
    await old(admin);
    const password = page.getByRole("dialog", { name: "Confirm it is you" });
    const confirm = async () => {
      await password.getByLabel("Password").fill(PASSWORD);
      await password.getByRole("button", { name: "Confirm" }).click();
    };
    await page.goto(`${APP_URL}/api-keys`);
    await page.getByRole("button", { name: "Generate Key" }).click();
    await page.getByLabel("Name").fill("Backend");
    await page.getByRole("button", { name: "Generate", exact: true }).click();
    await password.getByRole("button", { name: "Cancel" }).click();
    await page.getByText("Nothing was changed").waitFor();
    await page.getByRole("button", { name: "Generate", exact: true }).click();
    await confirm();
    await page.getByRole("dialog", { name: "Key Created" }).waitFor();

    await page.goto(`${APP_URL}/webhooks`);
    await page.getByRole("button", { name: "Add endpoint" }).click();
    await page.getByLabel("Endpoint URL").fill("http://127.0.0.1:9/old");
    await page.getByRole("button", { name: "Select all" }).click();
    await page.getByRole("dialog").getByRole("button", { name: "Add endpoint" }).click();
    await confirm();
    await page.getByRole("dialog", { name: "Signing secret" }).waitFor();
  });

  test("a team of somebody whose address is not confirmed sends no invitations, and says so", async () => {
    const { page } = await person("unconfirmed");
    await page.goto(`${APP_URL}/register`);
    await page.getByLabel("Name").fill("Call 123");
    await page.getByLabel("Email").fill("unconfirmed@people.test");
    await page.getByLabel("Password").fill(PASSWORD);
    await page.getByRole("button", { name: "Create account" }).click();
    await page.waitForURL(/\/onboarding\/team/);
    await page.getByLabel("Team name").fill("Unconfirmed");
    await page.getByRole("button", { name: "Create team" }).click();
    await page.waitForURL(/\/onboarding\/profile/);

    // A field that was filled in before can be emptied here.
    await page.getByLabel("Tax ID").fill("WRONG-1");
    await page.getByRole("button", { name: "Continue" }).click();
    await page.waitForURL(/\/onboarding\/wallet/);
    await page.goto(`${APP_URL}/onboarding/profile`);
    await expect.poll(() => page.getByLabel("Tax ID").inputValue()).toBe("WRONG-1");
    await page.getByLabel("Tax ID").fill("");
    await page.getByRole("button", { name: "Continue" }).click();
    await page.waitForURL(/\/onboarding\/wallet/);
    const [{ tax_id: taxId }] = await lab.sql`SELECT tax_id FROM merchant_profiles p
      JOIN organization o ON o.id = p.organization_id WHERE o.name = 'Unconfirmed'`;
    expect(taxId || null).toBeNull();

    await page.goto(`${APP_URL}/onboarding/invite`);
    await page.getByText("confirm your own address first").waitFor();
    await picture(page, "onboarding-unconfirmed");
    await page.goto(`${APP_URL}/settings`);

    // The wallet field of a network that is off is not on screen, and does not block saving.
    const network = page.getByRole("switch", { name: /Take payments on/ }).first();
    if (!(await network.isChecked())) await network.click();
    await page.getByLabel("Use a different wallet here").first().click();
    await network.click();
    await page.getByLabel("Wallet address").fill(nobody.address);
    await page.getByRole("button", { name: "Save", exact: true }).first().click();
    await page.getByText("Payout settings saved").waitFor();

    await page.getByRole("tab", { name: "Team" }).click();
    await page.getByText("confirm your own address first").waitFor();
    expect(await page.getByRole("button", { name: "Invite" }).count()).toBe(0);
    await picture(page, "team-unconfirmed");
  });

  test("ownership moves only when the server agrees, and then for good", async () => {
    const [owner, heir] = await Promise.all([teammate("owner"), teammate("member")]);
    const { page } = owner;
    let calls = 0;
    await page.route("**/organization/update-member-role", (route) => {
      calls++;
      return calls === 1 ? route.fulfill({ status: 500, contentType: "application/json", body: "{}" }) : route.continue();
    });
    await old(owner);
    await page.goto(`${APP_URL}/settings`);
    await page.getByRole("tab", { name: "Team" }).click();
    await page.getByLabel("Transfer ownership").click();
    await page.getByRole("option", { name: heir.email }).click();
    await page.getByRole("button", { name: "Transfer", exact: true }).click();
    const dialog = page.getByRole("dialog");
    await dialog.getByRole("button", { name: "Transfer ownership" }).click();
    await dialog.getByRole("alert").waitFor();
    expect(calls).toBe(1);
    await dialog.getByRole("button", { name: "Transfer ownership" }).click();
    const password = page.getByRole("dialog", { name: "Confirm it is you" });
    await password.getByLabel("Password").fill(PASSWORD);
    await picture(page, "transfer-password");
    await password.getByRole("button", { name: "Confirm" }).click();
    // The page loads anew, so nothing of the owner's stays on screen.
    await page.getByText("Only an owner or admin can change this.").first().waitFor();
    const roles = await lab.sql`SELECT u.email, m.role FROM member m JOIN "user" u ON u.id = m.user_id
      WHERE u.email IN ${lab.sql([owner.email, heir.email])}`;
    expect(Object.fromEntries(roles.map((r) => [r.email, r.role]))).toEqual({ [owner.email]: "member", [heir.email]: "owner" });
    await page.goto(`${APP_URL}/api-keys`);
    await page.getByRole("heading", { level: 1 }).waitFor();
    expect(await page.getByRole("button", { name: /Generate/ }).count()).toBe(0);
  });

  test("F5 a removed member has no access from that moment on", async () => {
    const [admin, member] = await Promise.all([teammate("admin"), teammate("member")]);
    expect((await member.request("GET", "/api/payments")).status).toBe(200);
    await admin.page.goto(`${APP_URL}/settings`);
    await admin.page.getByRole("tab", { name: "Team" }).click();
    await admin.page.getByRole("button", { name: `Remove ${member.email}` }).click();
    await admin.page.getByRole("dialog").getByRole("button", { name: "Remove" }).click();
    await admin.page.getByText(`${member.email} was removed`).waitFor();
    for (const route of ["/api/payments", "/api/settings", "/api/customers", "/api/settings/team"]) {
      expect([route, (await member.request("GET", route)).status]).toEqual([route, 403]);
    }
    await member.page.goto(`${APP_URL}/overview`);
    await member.page.waitForURL(/\/onboarding\/team/);
  });
});

describe("screens", () => {
  test("every page of accounts and settings fits a phone and complains about nothing", async () => {
    const owner = await teammate("owner");
    const { page } = owner;
    for (const path of ["/settings", "/settings/team/new", "/user/settings", "/api-keys", "/onboarding/wallet", "/onboarding/profile", "/onboarding/invite"]) {
      await page.setViewportSize({ width: 1440, height: 900 });
      await page.goto(APP_URL + path);
      await page.getByRole("heading", { level: 1 }).waitFor();
      await page.waitForLoadState("networkidle");
      await fitsPhone(page);
      await picture(page, `page${path.replaceAll("/", "-")}`);
    }
    for (const tab of ["Team", "Business Profile", "Checkout Defaults", "Notifications"]) {
      await page.goto(`${APP_URL}/settings`);
      await page.getByRole("tab", { name: tab }).click();
      await page.getByRole("tabpanel", { name: tab }).waitFor();
      await fitsPhone(page);
      await picture(page, `settings-${tab.split(" ")[0].toLowerCase()}`);
    }
    expect(owner.errors).toEqual([]);
  });

  test("the first-product guide says when the link failed, and makes one product only", async () => {
    const fresh = await createMerchant(lab);
    const { page, context } = await person("starter");
    for (const pair of (await fresh.cookie()).split("; ")) {
      const at = pair.indexOf("=");
      await context.addCookies([{ name: pair.slice(0, at), value: pair.slice(at + 1), url: APP_URL }]);
    }
    await page.route("**/api/checkout-links", (route) => route.abort());
    const menu = (name: string) => page.getByRole("link", { name, exact: true }).first().click();
    // Seen without the product, and kept like that for a while.
    await page.goto(`${APP_URL}/products`);
    await page.getByRole("heading", { level: 1 }).waitFor();
    await menu("Overview");
    await page.getByRole("button", { name: "Get started" }).click();
    await page.getByLabel("Product name").fill("First beans");
    await page.getByLabel("Price 1 network").click();
    await page.getByRole("option").first().click();
    await page.getByLabel("Price 1 token").click();
    await page.getByRole("option", { name: "USDC" }).click();
    await page.getByLabel("Price 1 amount").fill("10");
    await page.getByRole("button", { name: "Create product" }).click();
    // Not any alert: Next has one of its own that reads out the page's title.
    const retry = page.getByRole("button", { name: "Create a checkout link" });
    await retry.waitFor();
    await page.locator('p[role="alert"]').waitFor();
    await picture(page, "guide-no-link");
    await page.unroute("**/api/checkout-links");
    await retry.click();
    await page.getByText(/\/checkout\//).waitFor();
    expect(await lab.sql`SELECT 1 FROM products WHERE organization_id = ${fresh.org}`).toHaveLength(1);
    await menu("Products");
    await page.getByText("First beans").first().waitFor();

    await lab.sql`UPDATE merchant_profiles SET legal_name = '', support_email = '' WHERE organization_id = ${fresh.org}`;
    await page.goto(`${APP_URL}/overview`);
    const unfinished = page.getByText("Finish setting up your team");
    const fill = async (label: string, value: string) => {
      await unfinished.waitFor();
      await menu("Settings");
      await page.getByRole("tab", { name: "Business Profile" }).click();
      await page.getByLabel(label).fill(value);
      await page.getByRole("tabpanel", { name: "Business Profile" }).getByRole("button", { name: "Save" }).click();
      await page.getByText("Business profile saved").first().waitFor();
      await menu("Overview");
      await page.waitForURL(/\/overview/);
      await page.getByRole("heading", { level: 1 }).waitFor();
    };
    await fill("Legal business name", "Beans Ltd");
    // No invoice is mailed without this one either.
    await page.getByText(/invoices are made but not mailed/).waitFor();
    await fill("Support email", "help@beans.test");
    await unfinished.waitFor({ state: "detached" });
    await fresh.receiver.close();
  });

  test("settings that cannot be loaded say so and can be tried again", async () => {
    const { page } = await teammate("owner");
    await page.route("**/api/settings", (route) => route.abort());
    await page.goto(`${APP_URL}/settings`);
    await alert(page).waitFor();
    await picture(page, "settings-failed");
    await page.unroute("**/api/settings");
    await page.getByRole("button", { name: "Try again" }).click();
    await page.getByLabel("Wallet address").waitFor();
  });
});

describe("doors", () => {
  test("B8 every answer has its headers, and a wallet still connects and pays", async () => {
    const checkout = await shop.checkout(await shop.product(), { token: "USDC" });
    for (const path of ["/login", `/checkout/${checkout}`, "/api/settings", "/no-such-page"]) {
      const { headers } = await fetch(lab.url + path, { redirect: "manual" });
      expect(headers.get("content-security-policy")).toContain("frame-ancestors 'none'");
      expect(headers.get("x-content-type-options")).toBe("nosniff");
      expect(headers.get("x-frame-options")).toBe("DENY");
      expect(headers.get("referrer-policy")).toBe(path.startsWith("/checkout") ? "same-origin" : "strict-origin-when-cross-origin");
      if (path.startsWith("/api")) expect(headers.get("x-request-id")).toMatch(/\S/);
    }

    // Nobody can pay while nothing watches the chain.
    lab.indexer = await lab.startIndexer();
    const buyer = await createBuyer(lab);
    const { errors, wallet, ...profile } = await browser.profile(buyer);
    const page = await profile.checkout(checkout);
    await page.getByRole("button", { name: /^pay \d/i }).click();
    await expect.poll(() => wallet.asked, { timeout: 15_000 }).toContain("eth_signTypedData_v4");
    // Anything the policy stops is an error in the console.
    expect(errors.filter((e) => /Content Security Policy|violates/.test(e))).toEqual([]);
  });

  test("B8 a checkout cannot be changed by who only knows its id", async () => {
    const checkout = await shop.checkout(await shop.product(), { token: "USDC" });
    const res = await fetch(`${lab.url}/api/checkout/${checkout}`, {
      method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify({ customer: { email: "x@y.test" } }),
    });
    expect(res.status).toBeGreaterThanOrEqual(401);
    expect(res.status).toBeLessThan(405);
  });

  test("the status needs a login and does not repeat what a broken node says", async () => {
    expect((await fetch(`${lab.url}/api/system/status`)).status).toBe(401);
    lab.live.rpc.mode = "limit";
    try {
      const res = await fetch(`${lab.url}/api/system/status`, { headers: { cookie: await shop.cookie() } });
      expect(res.status).toBe(200);
      expect(await res.text()).not.toMatch(/http|127\.0\.0\.1|viem|rpc|eth_/i);
    } finally {
      lab.live.rpc.mode = "ok";
    }
  });

  test("login and registration are readable before any script has loaded", async () => {
    for (const [path, text] of [["/login", "Welcome back to Paylix"], ["/register", "Get started with Paylix"]]) {
      expect(await (await fetch(lab.url + path)).text()).toContain(text);
    }
  });

  test("F6 forged addresses do not help to guess a password", async () => {
    const guess = (email: string, n: number) =>
      fetch(`${lab.url}/api/auth/sign-in/email`, {
        method: "POST",
        // The proxy adds the real address at the end; everything before it is the visitor's word.
        headers: { "content-type": "application/json", origin: APP_URL, "x-forwarded-for": `198.51.100.${n}, 10.7.0.1` },
        body: JSON.stringify({ email, password: `guess number ${n}` }),
      }).then((r) => r.status);
    const answers: number[] = [];
    for (let n = 1; n <= 12; n++) answers.push(await guess(shop.email, n));
    expect(answers.filter((s) => s === 429).length).toBeGreaterThan(5);
    // Somebody else, at their own address, is not held up.
    const other = await person("bystander");
    await other.register();
  });

  test("F7 closed sign-up lets only the invited in; without mail everything else works", async () => {
    await lab.web.stop();
    lab.web = await lab.startWeb({ DISABLE_SIGNUP: "true", MAIL_DRIVER: "" });
    const stranger = await person("late");
    await stranger.page.goto(`${APP_URL}/register`);
    await stranger.page.getByText("Registration is closed").first().waitFor();
    await picture(stranger.page, "register-closed");
    const refused = await stranger.request("POST", "/api/auth/sign-up/email", { name: "x", email: stranger.email, password: PASSWORD });
    expect(refused.status).toBe(403);
    await stranger.page.goto(`${APP_URL}/login`);
    expect(await stranger.page.getByRole("link", { name: "Sign up" }).count()).toBe(0);
    await stranger.page.getByRole("link", { name: "Forgot your password?" }).click();
    await stranger.page.getByText("Ask its operator").waitFor();
    await picture(stranger.page, "forgot-no-mail");

    const cookie = await shop.cookie();
    const invited = await fetch(`${lab.url}/api/auth/organization/invite-member`, {
      method: "POST", headers: { cookie, origin: APP_URL, "content-type": "application/json" },
      body: JSON.stringify({ email: stranger.email, role: "admin", organizationId: shop.org }),
    }).then((r) => r.json());
    expect(invited.mailSent).toBe(false);
    const team = await fetch(`${lab.url}/api/settings/team`, { headers: { cookie } }).then((r) => r.json());
    const { link } = team.pending.find((p: any) => p.email === stranger.email);
    await stranger.page.goto(link);
    await stranger.page.getByLabel("Name").fill("Late");
    await stranger.page.getByLabel("Password").fill(PASSWORD);
    await stranger.page.getByRole("button", { name: "Create account" }).click();
    await stranger.page.getByRole("button", { name: "Join team" }).click();
    await stranger.page.waitForURL(/\/overview/);
  });
});
