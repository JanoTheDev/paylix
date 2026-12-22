import { randomUUID } from "node:crypto";
import { auditLogs, member, merchantPayoutWallets, merchantProfiles } from "@paylix/db/schema";
import { and, desc, eq } from "drizzle-orm";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { PASSWORD, type Person, TEST_DB, age, db, someone } from "./accounts-setup";
import { GET, PATCH } from "@/app/api/settings/route";
import { resolvePayoutWallet } from "@/lib/payout-wallets";

const A = `0x${"a1".repeat(20)}`;
const B = `0x${"b2".repeat(20)}`;
const networkKey = "base-sepolia";

describe.skipIf(!TEST_DB)("settings", () => {
  let owner: Person;
  let organizationId = "";
  const save = (body: unknown, person = owner) => person.call(PATCH, { method: "PATCH", body });
  const profile = async () =>
    (await db.select().from(merchantProfiles).where(eq(merchantProfiles.organizationId, organizationId)))[0];
  const join = async (role: string) => {
    const person = await someone();
    const userId = (await person.session())?.user.id as string;
    await db.insert(member).values({ id: randomUUID(), organizationId, userId, role });
    await person.auth("/organization/set-active", { organizationId });
    return person;
  };

  beforeEach(async () => {
    owner = await someone();
    organizationId = await owner.makeTeam();
  });

  it("changes only what is sent", async () => {
    await save({ businessProfile: { legalName: "Acme", city: "Paris", taxId: "FR1", supportEmail: "a@acme.test" } });
    expect((await save({ businessProfile: { city: "Lyon" } })).status).toBe(200);
    expect(await profile()).toMatchObject({ legalName: "Acme", city: "Lyon", taxId: "FR1", supportEmail: "a@acme.test" });
    await save({ notificationPreferences: { pastDueReminders: false } });
    await save({ notificationsEnabled: false });
    expect(await profile()).toMatchObject({ legalName: "Acme", notificationsEnabled: false });
  });

  it("gives the payout wallet to the team, for whoever creates the checkout", async () => {
    expect((await save({ walletAddress: A, networks: [{ networkKey, enabled: true }] })).status).toBe(200);
    expect(await resolvePayoutWallet({ organizationId, networkKey })).toBe(A);
    const colleague = await join("admin");
    expect((await colleague.call(GET)).body).toMatchObject({ walletAddress: A, role: "admin" });
    const other = await owner.makeTeam("Other");
    expect(other).not.toBe(organizationId);
    expect((await owner.call(GET)).body.walletAddress).toBeNull();
  });

  it("lets a member change nothing of the team, only their own name", async () => {
    const person = await join("member");
    for (const body of [
      { walletAddress: B },
      { networks: [{ networkKey, enabled: false }] },
      { businessProfile: { legalName: "Mine" } },
      { notificationsEnabled: false },
      { notificationPreferences: { pastDueReminders: false } },
      { name: "Me", walletAddress: B },
    ]) {
      expect((await save(body, person)).status, JSON.stringify(body)).toBe(403);
    }
    expect((await save({ name: "Me" }, person)).body).toMatchObject({ name: "Me" });
    expect((await profile())?.defaultPayoutWallet ?? null).toBeNull();
  });

  it("writes nothing at all when one part is wrong", async () => {
    await save({ walletAddress: A, networks: [{ networkKey, enabled: true }] });
    const bad = await save({
      walletAddress: B,
      networks: [{ networkKey, enabled: true, overrideAddress: B }, { networkKey: "bitcoin", enabled: true }],
    });
    expect(bad.status).toBe(409);
    expect(bad.body.error.code).toBe("network_unavailable");
    expect(await resolvePayoutWallet({ organizationId, networkKey })).toBe(A);
  });

  it("refuses addresses nobody owns, and networks this server does not serve", async () => {
    const status = async (body: unknown) => (await save(body)).status;
    expect(await status({ walletAddress: `0x${"0".repeat(40)}` })).toBe(400);
    expect(await status({ walletAddress: "0x12" })).toBe(400);
    expect(await status({ networks: [{ networkKey, enabled: true, overrideAddress: `0x${"0".repeat(40)}` }] })).toBe(400);
    // On, but no address to pay to.
    expect(await status({ networks: [{ networkKey, enabled: true }] })).toBe(400);
    for (const key of ["base", "polygon", "solana"]) {
      expect(await status({ walletAddress: A, networks: [{ networkKey: key, enabled: true }] })).toBe(409);
    }
    expect((await owner.call(GET)).body.networks.map((n: { networkKey: string }) => n.networkKey)).toEqual([networkKey]);
  });

  it("can still switch off a network that is no longer served", async () => {
    await db.insert(merchantPayoutWallets).values({ organizationId, networkKey: "solana", enabled: true });
    expect((await save({ networks: [{ networkKey: "solana", enabled: false }] })).status).toBe(200);
    const [row] = await db.select().from(merchantPayoutWallets).where(eq(merchantPayoutWallets.organizationId, organizationId));
    expect(row.enabled).toBe(false);
  });

  it("keeps a network's own address when it is switched off and on", async () => {
    await save({ networks: [{ networkKey, enabled: true, overrideAddress: B }] });
    await save({ networks: [{ networkKey, enabled: false }] });
    await save({ networks: [{ networkKey, enabled: true }] });
    expect(await resolvePayoutWallet({ organizationId, networkKey })).toBe(B);
  });

  it("asks for the password before money goes elsewhere, unless you just signed in", async () => {
    await save({ walletAddress: A, networks: [{ networkKey, enabled: true }] });
    await age(owner);
    const refused = await save({ walletAddress: B });
    expect(refused).toMatchObject({ status: 403, body: { error: { code: "password_required" } } });
    expect((await save({ walletAddress: B, currentPassword: "wrong" })).body.error.code).toBe("wrong_password");
    expect((await save({ networks: [{ networkKey, enabled: true, overrideAddress: B }] })).status).toBe(403);
    expect((await profile()).defaultPayoutWallet).toBe(A);

    // Nothing moves here, so nothing is asked.
    expect((await save({ walletAddress: A, businessProfile: { city: "Rome" } })).status).toBe(200);
    expect((await save({ walletAddress: B, currentPassword: PASSWORD })).status).toBe(200);
    expect((await profile()).defaultPayoutWallet).toBe(B);
  });

  it("stops guessing the password here", async () => {
    await age(owner);
    const codes = [];
    for (let i = 0; i < 7; i++) codes.push((await save({ walletAddress: B, currentPassword: `wrong${i}` })).status);
    expect(codes.slice(0, 5)).toEqual([403, 403, 403, 403, 403]);
    expect(codes.at(-1)).toBe(429);
  });

  it("counts only wrong passwords, and all of them together", async () => {
    await age(owner);
    for (let i = 0; i < 7; i++) {
      expect((await save({ walletAddress: i % 2 ? A : B, currentPassword: PASSWORD })).status).toBe(200);
    }
    const wrong = [
      () => save({ walletAddress: A, currentPassword: "wrong" }),
      () => owner.auth("/two-factor/enable", { password: "wrong" }),
      () => owner.auth("/two-factor/disable", { password: "wrong" }),
      () => owner.auth("/two-factor/get-totp-uri", { password: "wrong" }),
      () => owner.auth("/change-password", { currentPassword: "wrong", newPassword: "a new long password" }),
    ];
    for (const guess of wrong) expect((await guess()).status).toBeLessThan(429);
    // A request that only carries a password must not start the count anew.
    await owner.auth("/organization/set-active", { organizationId, password: "wrong", currentPassword: "wrong" });
    expect((await owner.auth("/two-factor/generate-backup-codes", { password: PASSWORD })).status).toBe(429);
    expect((await save({ walletAddress: A, currentPassword: PASSWORD })).status).toBe(429);
  });

  it("logs the old and the new payout address", async () => {
    await save({ walletAddress: A });
    await save({ walletAddress: B });
    await vi.waitFor(async () => {
      const [row] = await db
        .select()
        .from(auditLogs)
        .where(and(eq(auditLogs.organizationId, organizationId), eq(auditLogs.action, "payout_wallet.changed")))
        .orderBy(desc(auditLogs.createdAt));
      expect(row.details).toMatchObject({ default: { from: A, to: B } });
      expect(row.livemode).toBe(false);
    });
  });
});
