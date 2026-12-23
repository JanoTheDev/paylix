/** Bills: made, changed, withdrawn and opened for payment, against a real Postgres. */
// First: it sets the database address before anything opens a connection.
import { call, db, hex, makeCustomer, makeMember, makePayment, makeTeam, signIn, TEST_DB, type Team } from "./setup";
import { randomUUID } from "node:crypto";
import { DEFAULT_NOTIFICATION_PREFERENCES } from "@paylix/db/notification-kinds";
import {
  checkoutSessions,
  coupons,
  customers,
  emailOutbox,
  idempotencyKeys,
  merchantProfiles,
  merchantPayoutWallets,
  paymentRequests,
  productPrices,
  products,
  user,
} from "@paylix/db/schema";
import { and, eq } from "drizzle-orm";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { __clearAllBuckets } from "@/lib/rate-limit";

vi.hoisted(() => {
  process.env.BASE_SEPOLIA_RPC_URL = "http://127.0.0.1:1";
  process.env.BASE_SEPOLIA_PAYMENT_VAULT = `0x${"11".repeat(20)}`;
  process.env.BASE_SEPOLIA_SUBSCRIPTION_MANAGER = `0x${"22".repeat(20)}`;
  process.env.NEXT_PUBLIC_MOCK_USDC_ADDRESS = `0x${"33".repeat(20)}`;
  process.env.BETTER_AUTH_URL = "http://shop.test";
  process.env.MAIL_DRIVER = "smtp";
});

const chain = vi.hoisted(() => ({ accepted: true }));
// The reads from the contract; the lab covers those.
vi.mock("@/lib/contract-version", () => ({ areContractsCurrent: async () => true }));
vi.mock("@/lib/accepted-tokens", () => ({ isTokenAccepted: async () => chain.accepted }));
vi.mock("@/app/api/_shared/platform-fee", async (original) => ({
  ...(await original<object>()),
  getPlatformFeeBps: async () => 50n,
}));

const list = await import("@/app/api/payment-requests/route");
const one = await import("@/app/api/payment-requests/[id]/route");
const { POST: voidRoute } = await import("@/app/api/payment-requests/[id]/void/route");
const checkout = await import("@/app/api/checkout/[id]/route");
const { POST: applyCoupon } = await import("@/app/api/checkout/[id]/apply-coupon/route");
const { POST: sendRoute } = await import("@/app/api/payment-requests/[id]/send/route");
const { GET: exportCsv } = await import("@/app/(dashboard)/payment-requests/export/route");
const { requestFilter } = await import("@/app/(dashboard)/payment-requests/filters");
const { findRequestByToken, openRequestCheckout } = await import("@/lib/payment-requests");
const { createCheckoutSession } = await import("@/lib/checkout-sessions");
const { eraseCustomer } = await import("@/lib/customer-data");

const USDC = { networkKey: "base-sepolia", tokenSymbol: "USDC" };
const WORK = {
  ...USDC,
  recipientName: "Ada Lovelace",
  recipientEmail: "ada@example.com",
  lines: [
    { description: "Design work", quantity: 2, unitAmount: "150000000" },
    { description: "Hosting", quantity: 1, unitAmount: "10000000" },
  ],
};

describe.skipIf(!TEST_DB)("payment requests", () => {
  let team: Team;
  let stranger: Team;
  let owner = "";

  beforeAll(async () => {
    team = await makeTeam();
    owner = await makeMember(team.id, "owner");
    stranger = await makeTeam();
    await db.insert(merchantPayoutWallets).values({
      organizationId: team.id,
      networkKey: "base-sepolia",
      walletAddress: `0x${"44".repeat(20)}`,
    });
  });
  beforeEach(() => {
    __clearAllBuckets();
    signIn(null);
    chain.accepted = true;
  });

  const post = (body: unknown, headers = {}) => call(list.POST, { key: team.key, body, headers });
  async function make(body: object = {}) {
    const response = await post({ ...WORK, ...body });
    expect(response.status).toBe(201);
    return (await response.json()) as { id: string; url: string; amount: string } & Record<string, unknown>;
  }
  const on = (id: string, more = {}) => ({ key: team.key, params: { id }, ...more });
  const rowOf = async (id: string) =>
    (await db.select().from(paymentRequests).where(eq(paymentRequests.id, id)))[0];
  const openedBy = async (url: string) => {
    const bill = await findRequestByToken(url.split("/r/")[1]);
    expect(bill).not.toBeNull();
    const opened = await openRequestCheckout(bill!);
    if (!opened.ok) throw new Error(opened.code);
    const id = opened.path.split("/")[2].split("?")[0];
    const [session] = await db.select().from(checkoutSessions).where(eq(checkoutSessions.id, id));
    return session;
  };
  const refusal = async (response: Response) => [response.status, (await response.json()).error.code];
  async function asMember(role = "member") {
    signIn({ userId: await makeMember(team.id, role), organizationId: team.id });
  }

  it("asks at the checkout for exactly what the bill says", async () => {
    const bill = await make({ taxRateBps: 1900, taxLabel: "VAT" });
    expect(bill).toMatchObject({
      status: "open",
      subtotalAmount: "310000000",
      taxAmount: "58900000",
      amount: "368900000",
      taxLabel: "VAT",
    });
    const session = await openedBy(bill.url);
    expect(session).toMatchObject({
      paymentRequestId: bill.id,
      amount: 368_900_000n,
      subtotalAmount: 310_000_000n,
      taxAmount: 58_900_000n,
      buyerEmail: "ada@example.com",
      buyerFirstName: "Ada",
      buyerLastName: "Lovelace",
      status: "active",
      ...USDC,
    });
    // Pressing the button again goes on with the same checkout.
    expect((await openedBy(bill.url)).id).toBe(session.id);
    const [product] = await db.select().from(products).where(eq(products.id, bill.id));
    expect(product).toMatchObject({ isInternal: true, name: "Design work and 1 more" });
  });

  it("gives who holds the link no way to the customer it names", async () => {
    const customer = await makeCustomer(team, { customerId: "named", email: "own@home.example" });
    const bill = await make({ customerId: "named", recipientEmail: "office@home.example" });
    const session = await openedBy(bill.url);
    const mine = { params: { id: session.id }, headers: { "x-checkout-key": session.clientSecret } };
    const patch = (body: object) => call(checkout.PATCH, { ...mine, method: "PATCH", body });
    expect(await refusal(await patch({ customer: { email: "evil@example.com" } }))).toEqual([409, "not_supported"]);
    expect((await patch({ customer: { country: "DE" } })).status).toBe(200);
    const [after] = await db.select().from(customers).where(eq(customers.id, customer.id));
    expect(after).toEqual(customer);

    const complete = async (customerId: string, of: { id: string; clientSecret: string }, billId: string) => {
      const payment = await makePayment(team, billId, customerId);
      await db.update(checkoutSessions).set({ status: "completed", completedAt: new Date(), paymentId: payment.id }).where(eq(checkoutSessions.id, of.id));
      const answer = await call(checkout.GET, { params: { id: of.id }, headers: { "x-checkout-key": of.clientSecret } });
      return answer.json();
    };
    expect(await complete(customer.id, session, bill.id)).toMatchObject({ status: "completed", portalToken: null, customerUuid: null });
    // Nor when the payment itself made the customer.
    const unnamed = await make();
    const open = await openedBy(unnamed.url);
    const fresh = await makeCustomer(team);
    expect(await complete(fresh.id, open, unnamed.id)).toMatchObject({ portalToken: null, customerUuid: null });
  });

  it("never hands the payer a checkout that somebody restarted", async () => {
    const bill = await make();
    const first = await openedBy(bill.url);
    await db.update(checkoutSessions).set({ status: "expired" }).where(eq(checkoutSessions.id, first.id));
    const restarted = await createCheckoutSession({
      organizationId: team.id,
      livemode: false,
      productId: bill.id,
      currency: USDC,
      ttlMs: 1_800_000,
      paymentRequestId: bill.id,
      restartedFrom: first.id,
    });
    if (!restarted.ok) throw new Error(restarted.code);
    expect((await openedBy(bill.url)).id).not.toBe(restarted.session.id);
    // A corrected address must not reach whoever restarted it.
    await asMember();
    await call(one.PATCH, { params: { id: bill.id }, method: "PATCH", body: { recipientEmail: "right@example.com" } });
    const [after] = await db.select().from(checkoutSessions).where(eq(checkoutSessions.id, restarted.session.id));
    expect(after.buyerEmail).toBeNull();
  });

  it("says in an open checkout that its bill was paid or withdrawn", async () => {
    for (const status of ["paid", "void"] as const) {
      const bill = await make();
      const session = await openedBy(bill.url);
      const read = async () => (await call(checkout.GET, { params: { id: session.id } })).json();
      expect(await read()).toMatchObject({ status: "active", bill: null });
      await db.update(paymentRequests).set({ status }).where(eq(paymentRequests.id, bill.id));
      expect(await read()).toMatchObject({ status: "expired", bill: status });
    }
  });

  it("takes no discount code: the sum is what the merchant billed", async () => {
    const session = await openedBy((await make()).url);
    await db.insert(coupons).values({ organizationId: team.id, code: "TENOFF", type: "percent", percentOff: 10, duration: "forever", livemode: false });
    const applied = await call(applyCoupon, {
      params: { id: session.id },
      headers: { "x-checkout-key": session.clientSecret },
      body: { code: "TENOFF" },
    });
    expect(await refusal(applied)).toEqual([409, "coupon_invalid"]);
    const [after] = await db.select().from(checkoutSessions).where(eq(checkoutSessions.id, session.id));
    expect(after).toMatchObject({ amount: session.amount, appliedCouponId: null });
  });

  it("keeps only a hash of the link, and finds nothing with a wrong one", async () => {
    const bill = await make();
    const token = bill.url.split("/r/")[1];
    expect(JSON.stringify(await rowOf(bill.id), (_, v) => (typeof v === "bigint" ? `${v}` : v))).not.toContain(token);
    for (const wrong of ["", "x", token.slice(1), `${token}a`, bill.id, (await rowOf(bill.id)).tokenHash]) {
      expect(await findRequestByToken(wrong)).toBeNull();
    }
    const read = await (await call(one.GET, on(bill.id))).json();
    expect(read).not.toHaveProperty("url");
    expect(JSON.stringify(read)).not.toContain("tokenHash");
  });

  it("is nobody else's: 404 for another team, on every route", async () => {
    const bill = await make();
    const theirs = { key: stranger.key, params: { id: bill.id } };
    expect((await call(one.GET, theirs)).status).toBe(404);
    expect((await call(voidRoute, { ...theirs, method: "POST" })).status).toBe(404);
    signIn({ userId: await makeMember(stranger.id, "owner"), organizationId: stranger.id });
    const signedIn = { params: { id: bill.id } };
    expect((await call(one.PATCH, { ...signedIn, method: "PATCH", body: { note: "x" } })).status).toBe(404);
    expect((await call(sendRoute, { ...signedIn, method: "POST" })).status).toBe(404);
    const seen = await (await call(list.GET, { key: stranger.key })).json();
    expect(seen.paymentRequests).toEqual([]);
    expect((await rowOf(bill.id)).status).toBe("open");
  });

  it("refuses a bill nobody can pay and leaves nothing behind", async () => {
    const count = () => db.$count(products, eq(products.organizationId, team.id));
    const before = await count();
    const line = (unitAmount: string, quantity = 1) => ({ lines: [{ description: "x", quantity, unitAmount }] });
    for (const wrong of [
      { recipientEmail: undefined },
      { lines: [] },
      line("0"),
      line("1"),
      line("1.5"),
      line("-5"),
      // More cents than a payment row can hold.
      line("30000000000000"),
      { tokenSymbol: "NOPE" },
      { networkKey: "nowhere" },
      { dueAt: "tomorrow" },
    ]) {
      expect(await refusal(await post({ ...WORK, ...wrong })), JSON.stringify(wrong)).toEqual([400, "validation_failed"]);
    }
    expect(await refusal(await post({ ...WORK, customerId: "nobody" }))).toEqual([404, "not_found"]);
    expect((await post({ ...WORK, networkKey: "ethereum" })).status).toBe(409);
    chain.accepted = false;
    expect(await refusal(await post(WORK))).toEqual([400, "no_active_prices"]);
    expect(await count()).toBe(before);
  });

  it("makes one bill for one idempotency key", async () => {
    const key = { "idempotency-key": randomUUID() };
    const [a, b] = [await post(WORK, key), await post(WORK, key)];
    expect((await a.json()).id).toBe((await b.json()).id);
  });

  it("is made out to a customer, by the merchant's own id", async () => {
    const customer = await makeCustomer(team, { customerId: "ada-1", email: "ada@home.example", firstName: "Ada" });
    const bill = await make({ customerId: "ada-1", recipientEmail: undefined, recipientName: undefined });
    expect(bill).toMatchObject({ customerId: "ada-1", recipientEmail: "ada@home.example", recipientName: "Ada" });
    expect(await openedBy(bill.url)).toMatchObject({ customerId: "ada-1" });
    // Erased: the bill is withdrawn, so no payment can bring the customer back.
    const session = await openedBy(bill.url);
    await eraseCustomer(customer);
    expect(await rowOf(bill.id)).toMatchObject({ status: "void", recipientEmail: null, recipientName: null });
    const again = await createCheckoutSession({
      organizationId: team.id,
      livemode: false,
      productId: bill.id,
      currency: USDC,
      ttlMs: 60_000,
      paymentRequestId: bill.id,
    });
    expect(again).toMatchObject({ ok: false, code: "invalid_state" });
    const [after] = await db.select().from(checkoutSessions).where(eq(checkoutSessions.id, session.id));
    expect(after).toMatchObject({ status: "expired", buyerEmail: null });
  });

  it("withdraws a bill, twice without an error, and ends its checkout", async () => {
    const bill = await make();
    const session = await openedBy(bill.url);
    for (let i = 0; i < 2; i++) {
      const answer = await call(voidRoute, on(bill.id, { method: "POST" }));
      expect(answer.status).toBe(200);
      expect(await answer.json()).toMatchObject({ id: bill.id, status: "void" });
    }
    const [after] = await db.select().from(checkoutSessions).where(eq(checkoutSessions.id, session.id));
    expect(after.expiresAt.getTime()).toBeLessThanOrEqual(Date.now());
    const withdrawn = await findRequestByToken(bill.url.split("/r/")[1]);
    expect(await openRequestCheckout(withdrawn!)).toMatchObject({ ok: false, code: "invalid_state" });
  });

  it("cannot be withdrawn or changed while it is being paid, or once it is paid", async () => {
    const bill = await make();
    const session = await openedBy(bill.url);
    await asMember();
    const edit = { params: { id: bill.id }, method: "PATCH", body: { note: "new" } };
    await db.update(checkoutSessions).set({ status: "relaying", relayTxHash: hex(32) }).where(eq(checkoutSessions.id, session.id));
    expect(await refusal(await call(voidRoute, { params: { id: bill.id }, method: "POST" }))).toEqual([409, "invalid_state"]);
    expect(await refusal(await call(one.PATCH, edit))).toEqual([409, "invalid_state"]);
    const payment = await makePayment(team, bill.id, (await makeCustomer(team)).id);
    await db.update(checkoutSessions).set({ status: "completed" }).where(eq(checkoutSessions.id, session.id));
    await db.update(paymentRequests).set({ status: "paid", paymentId: payment.id }).where(eq(paymentRequests.id, bill.id));
    expect(await refusal(await call(voidRoute, { params: { id: bill.id }, method: "POST" }))).toEqual([409, "invalid_state"]);
    expect(await refusal(await call(one.PATCH, edit))).toEqual([409, "invalid_state"]);
    expect(await refusal(await call(sendRoute, { params: { id: bill.id }, method: "POST" }))).toEqual([409, "invalid_state"]);
    expect((await rowOf(bill.id)).status).toBe("paid");
  });

  it("changes an open bill: the old checkout ends, a new one asks for the new sum", async () => {
    const bill = await make({ taxRateBps: 1900, dueAt: "2030-01-31T00:00:00Z" });
    const old = await openedBy(bill.url);
    await db.update(paymentRequests).set({ dueReminderSentAt: new Date() }).where(eq(paymentRequests.id, bill.id));
    await asMember();
    const change = (body: object) =>
      call(one.PATCH, { params: { id: bill.id }, method: "PATCH", body });

    // The words around the price leave the checkout alone.
    expect((await call(one.PATCH, { params: { id: bill.id }, method: "PATCH", body: { note: "Thanks" } })).status).toBe(200);
    expect((await openedBy(bill.url)).id).toBe(old.id);
    expect((await rowOf(bill.id)).dueReminderSentAt).not.toBeNull();

    const changed = await change({
      lines: [{ description: "Less work", quantity: 1, unitAmount: "100000000" }],
      taxRateBps: null,
      taxLabel: null,
      dueAt: "2030-02-28T00:00:00Z",
    });
    expect(await changed.json()).toMatchObject({ amount: "100000000", taxAmount: null, taxLabel: null, note: "Thanks" });
    expect((await rowOf(bill.id)).dueReminderSentAt).toBeNull();
    const fresh = await openedBy(bill.url);
    expect(fresh.id).not.toBe(old.id);
    expect(fresh).toMatchObject({ amount: 100_000_000n, taxAmount: null });
    const [price] = await db.select().from(productPrices).where(eq(productPrices.productId, bill.id));
    expect(price.amount).toBe(100_000_000n);

    expect(await refusal(await change({ recipientEmail: null }))).toEqual([400, "validation_failed"]);
    expect(await refusal(await change({ lines: [] }))).toEqual([400, "validation_failed"]);
  });

  it("leaves the checkout alone when the form is saved with the same lines and tax", async () => {
    const bill = await make({ taxRateBps: 1900 });
    const session = await openedBy(bill.url);
    await asMember();
    const save = (body: object) => call(one.PATCH, { params: { id: bill.id }, method: "PATCH", body });
    const form = {
      recipientName: "Grace Brewster Hopper",
      recipientEmail: "grace@example.com",
      lines: WORK.lines,
      taxRateBps: 1900,
      taxLabel: null,
      note: "typo",
      dueAt: null,
      remindersEnabled: true,
    };
    expect((await save(form)).status).toBe(200);
    // The receipt goes to the corrected address.
    expect(await openedBy(bill.url)).toMatchObject({
      id: session.id,
      buyerEmail: "grace@example.com",
      buyerFirstName: "Grace",
      buyerLastName: "Brewster Hopper",
    });
    expect((await save({})).status).toBe(200);
    // While a payment is being checked, before it counts as sent.
    await db.update(checkoutSessions).set({ relayInFlightAt: new Date() }).where(eq(checkoutSessions.id, session.id));
    expect(await refusal(await save({ note: "later" }))).toEqual([409, "invalid_state"]);
    await db.update(checkoutSessions).set({ relayInFlightAt: null }).where(eq(checkoutSessions.id, session.id));
    // The same sum in other lines is another bill.
    expect((await save({ ...form, lines: [{ description: "All", quantity: 1, unitAmount: "310000000" }] })).status).toBe(200);
    expect((await openedBy(bill.url)).id).not.toBe(session.id);
  });

  it("is forgotten with the customer: every checkout, the note and the stored answer", async () => {
    const customer = await makeCustomer(team, { customerId: "forget", email: "forget@home.example" });
    const named = await post({ ...WORK, customerId: "forget", recipientEmail: undefined }, { "idempotency-key": randomUUID() });
    expect(named.status).toBe(201);
    // Named nobody; the payment made it theirs.
    const bill = await make({ note: "Dear Ada" });
    const first = await openedBy(bill.url);
    await db.update(checkoutSessions).set({ status: "expired" }).where(eq(checkoutSessions.id, first.id));
    const payment = await makePayment(team, bill.id, customer.id);
    await db.update(paymentRequests).set({ status: "paid", paymentId: payment.id, customerId: customer.id }).where(eq(paymentRequests.id, bill.id));
    expect(await eraseCustomer(customer)).toEqual({ paying: false, live: [] });
    const [old] = await db.select().from(checkoutSessions).where(eq(checkoutSessions.id, first.id));
    expect(old).toMatchObject({ buyerEmail: null, buyerFirstName: null, buyerLastName: null });
    expect(await rowOf(bill.id)).toMatchObject({ status: "paid", note: null });
    const answers = await db.select().from(idempotencyKeys).where(eq(idempotencyKeys.organizationId, team.id));
    expect(answers.length).toBeGreaterThan(0);
    expect(JSON.stringify(answers)).not.toContain("forget@home.example");
  });

  it("refuses to promise a mail that the team switched off", async () => {
    const quiet = await makeTeam();
    const notificationPreferences = { ...DEFAULT_NOTIFICATION_PREFERENCES, paymentRequest: false };
    await db
      .insert(merchantProfiles)
      .values({ organizationId: quiet.id, notificationPreferences })
      .onConflictDoUpdate({ target: merchantProfiles.organizationId, set: { notificationPreferences } });
    const refused = await call(list.POST, { key: quiet.key, body: { ...WORK, sendEmail: true } });
    expect(await refusal(refused)).toEqual([409, "invalid_state"]);
    expect(await db.$count(paymentRequests, eq(paymentRequests.organizationId, quiet.id))).toBe(0);
  });

  it("mails nothing for a team nobody stands for with a confirmed address", async () => {
    const confirmed = (emailVerified: boolean) => db.update(user).set({ emailVerified }).where(eq(user.id, owner));
    const bill = await make();
    await confirmed(false);
    expect(await refusal(await post({ ...WORK, sendEmail: true }))).toEqual([409, "invalid_state"]);
    await asMember();
    expect(await refusal(await call(sendRoute, { params: { id: bill.id }, method: "POST" }))).toEqual([409, "invalid_state"]);
    signIn(null);
    await confirmed(true);
    expect((await post({ ...WORK, sendEmail: true })).status).toBe(201);
  });

  it("queues the mail with the bill, and again by hand a few times", async () => {
    const mails = (id: string) =>
      db.select().from(emailOutbox).where(and(eq(emailOutbox.organizationId, team.id), eq(emailOutbox.kind, "payment-request")))
        .then((rows) => rows.filter((row) => row.data.requestId === id));
    const bill = await make({ sendEmail: true });
    // The address is looked up when the mail goes out.
    expect(await mails(bill.id)).toMatchObject([{ recipient: null }]);
    expect(await mails((await make()).id)).toHaveLength(0);
    await asMember();
    const send = () => call(sendRoute, { params: { id: bill.id }, method: "POST" });
    expect([(await send()).status, (await send()).status, (await send()).status, (await send()).status]).toEqual([200, 200, 200, 429]);
    expect(await mails(bill.id)).toHaveLength(4);
  });

  it("lists by status, finds by words, and writes the same to the file", async () => {
    const mine = await makeTeam();
    const row = (values: Partial<typeof paymentRequests.$inferInsert>) => ({
      organizationId: mine.id,
      livemode: false,
      tokenHash: hex(32),
      lines: [{ description: "Logo", quantity: 1, unitAmount: "1500000" }],
      subtotalAmount: 1_500_000n,
      amount: 1_500_000n,
      ...USDC,
      ...values,
    });
    await db.insert(paymentRequests).values([
      row({ recipientName: "Late", dueAt: new Date(Date.now() - 1000) }),
      row({ recipientName: "=1+1", dueAt: new Date(Date.now() + 1e8) }),
      row({ recipientName: "Gone", status: "void", dueAt: new Date(0), lines: [{ description: "100% wool", quantity: 1, unitAmount: "1500000" }] }),
    ]);
    const names = async (q: string, status?: string) =>
      (await db.select().from(paymentRequests).where(requestFilter({ organizationId: mine.id, livemode: false }, q, status))).map((r) => r.recipientName).sort();
    expect(await names("", "overdue")).toEqual(["Late"]);
    expect(await names("", "open")).toEqual(["=1+1", "Late"]);
    expect(await names("LOGO")).toEqual(["=1+1", "Late"]);
    expect(await names("100% w")).toEqual(["Gone"]);
    expect(await names("description")).toEqual([]);

    const api = await (await call(list.GET, { key: mine.key, path: "/api/payment-requests?status=void&limit=1" })).json();
    expect(api).toMatchObject({ has_more: false, paymentRequests: [{ recipientName: "Gone" }] });
    expect((await call(list.GET, { key: mine.key, path: "/api/payment-requests?status=late" })).status).toBe(400);

    signIn({ userId: await makeMember(mine.id, "member"), organizationId: mine.id });
    const csv = await (await call(exportCsv as never, { path: "/x?status=open" })).text();
    expect(csv.trim().split("\r\n")).toHaveLength(3);
    expect(csv).toContain(`"'=1+1"`);
    expect(csv).toContain(",1.5,0,1.5,USDC,");
  });
});
