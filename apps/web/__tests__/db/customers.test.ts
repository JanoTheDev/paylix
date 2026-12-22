// First: it sets the database address before anything opens a connection.
import {
  call,
  db,
  hex,
  makeCustomer,
  makeMember,
  makePayment,
  makeProduct,
  makeTeam,
  signIn,
  TEST_DB,
  type Team,
} from "./setup";
import {
  checkoutSessions,
  customerNotificationPreferences,
  customers,
  customerWallets,
  emailOutbox,
  idempotencyKeys,
  invoices,
  paymentRequests,
  payments,
  refundRequests,
  refunds,
  subscriptions,
  webhookDeliveries,
  webhooks,
} from "@paylix/db/schema";
import { and, eq, getTableColumns, sql } from "drizzle-orm";
import { beforeEach, describe, expect, it } from "vitest";
import { acquireRelayLock } from "@/app/api/checkout/[id]/relay/lock";
import { POST as remove } from "@/app/api/customers/[id]/delete/route";
import { GET as exportOne } from "@/app/api/customers/[id]/export/route";
import { GET as portalUrl } from "@/app/api/customers/[id]/portal-url/route";
import { GET as read, PATCH as update } from "@/app/api/customers/[id]/route";
import { GET as exportCsv } from "@/app/api/customers/export/route";
import { GET as list, POST as create } from "@/app/api/customers/route";

// Each value is unlike anything else in the database, so a search finds leaks.
const PERSONAL = {
  email: "zelda.private@example.com",
  firstName: "Zeldaprivate",
  lastName: "Quixoticprivate",
  phone: "+31 6 98765432",
  country: "NL",
  taxId: "NL999888777B01",
};

describe.skipIf(!TEST_DB)("customers", () => {
  let team: Team;

  beforeEach(async () => {
    signIn(null);
    team = await makeTeam();
  });

  const on = (id: string, extra: object = {}) => ({ key: team.key, params: { id }, ...extra });
  const code = async (response: Response) => [response.status, (await response.json()).error?.code];

  /** A customer with a row in every table that points at one. */
  async function fullCustomer(status: "active" | "cancelled" = "cancelled") {
    const base = { organizationId: team.id, livemode: false };
    const product = await makeProduct(team);
    const customer = await makeCustomer(team, {
      ...PERSONAL,
      customerId: "ext-zelda",
      walletAddress: hex(20),
      metadata: { crm: "privatecrm" },
    });
    const payment = await makePayment(team, product.id, customer.id);
    const buyer = {
      buyerEmail: PERSONAL.email,
      buyerFirstName: PERSONAL.firstName,
      buyerLastName: PERSONAL.lastName,
      buyerPhone: PERSONAL.phone,
      buyerTaxId: PERSONAL.taxId,
      buyerCountry: PERSONAL.country,
    };
    const session = {
      ...base,
      ...buyer,
      productId: product.id,
      merchantWallet: "0x1",
      amount: 1n,
      expiresAt: new Date(),
    };
    // One found by the merchant's id, one only by its payment.
    await db.insert(checkoutSessions).values({ ...session, customerId: "ext-zelda" });
    await db.insert(checkoutSessions).values({ ...session, paymentId: payment.id });
    const [subscription] = await db
      .insert(subscriptions)
      .values({
        ...base,
        productId: product.id,
        customerId: customer.id,
        subscriberAddress: hex(20),
        contractAddress: hex(20),
        networkKey: "base-sepolia",
        tokenSymbol: "USDC",
        status,
      })
      .returning();
    await db.insert(customerWallets).values({ customerId: customer.id, address: hex(20) });
    await db
      .insert(customerNotificationPreferences)
      .values({ customerId: customer.id, category: "marketing", optedIn: false });
    const [asked] = await db
      .insert(refundRequests)
      .values({
        ...base,
        paymentId: payment.id,
        customerId: customer.id,
        amount: 5,
        reason: "privatereason",
      })
      .returning();
    const [refund] = await db
      .insert(refunds)
      .values({
        ...base,
        paymentId: payment.id,
        amount: 5,
        reason: "privatereason",
        txHash: hex(32),
        networkKey: "base-sepolia",
      })
      .returning();
    const [hook] = await db
      .insert(webhooks)
      .values({ ...base, url: "https://example.com/h", secret: "s", events: [] })
      .returning();
    for (const event of ["payment.refunded", "refund.requested"]) {
      await db.insert(webhookDeliveries).values({
        webhookId: hook.id,
        livemode: false,
        event,
        payload: { event, data: { paymentId: payment.id, amount: 5, reason: "privatereason" } },
      });
    }
    await db.insert(emailOutbox).values({
      organizationId: team.id,
      kind: "merchant-refund-requested",
      dedupeKey: `merchant-refund-requested:${asked.id}:user_1`,
      recipient: "owner@shop.example",
      data: { line: `0.05 USDC for Pro by ${PERSONAL.email}: privatereason` },
    });
    for (const [key, responseBody] of [
      ["made", { customer: { id: customer.id, email: PERSONAL.email } }],
      ["refunded", refund],
    ] as const) {
      await db.insert(idempotencyKeys).values({
        organizationId: team.id,
        livemode: false,
        key: `test:${key}`,
        requestHash: "x",
        responseStatus: 200,
        responseBody,
        completedAt: new Date(),
        expiresAt: new Date(Date.now() + 3_600_000),
      });
    }
    await db.insert(paymentRequests).values({
      ...base,
      tokenHash: hex(32),
      customerId: customer.id,
      recipientName: PERSONAL.firstName,
      recipientEmail: PERSONAL.email,
      lines: [],
      subtotalAmount: 1n,
      amount: 1n,
      networkKey: "base-sepolia",
      tokenSymbol: "USDC",
    });
    const [invoice] = await db
      .insert(invoices)
      .values({
        ...base,
        paymentId: payment.id,
        customerId: customer.id,
        hostedToken: hex(16),
        number: "INV-1",
        subtotalCents: 1000,
        totalCents: 1000,
        customerEmail: PERSONAL.email,
        customerName: "Zeldaprivate Quixoticprivate",
      })
      .returning();
    return { customer, payment, subscription, invoice };
  }

  it("is found by the merchant's own id and by ours", async () => {
    const customer = await makeCustomer(team, { customerId: "user@x.com/1" });
    for (const id of ["user@x.com/1", customer.id]) {
      const response = await call(read, on(id));
      expect(response.status).toBe(200);
      expect((await response.json()).customer.id).toBe(customer.id);
      expect((await call(portalUrl, on(id))).status).toBe(200);
    }
    expect((await call(read, on("nobody"))).status).toBe(404);
  });

  it("prefers our id when another customer's own id looks the same", async () => {
    const real = await makeCustomer(team);
    await makeCustomer(team, { customerId: real.id });
    expect((await (await call(read, on(real.id))).json()).customer.id).toBe(real.id);
  });

  it("is created and changed by key", async () => {
    const created = await call(create, { key: team.key, body: { firstName: "Al", country: "nl" } });
    expect(created.status).toBe(200);
    const { customer } = await created.json();
    expect(customer).toMatchObject({ firstName: "Al", country: "NL" });
    const changed = await call(update, on(customer.customerId, { method: "PATCH", body: { email: "a@b.co", country: null } }));
    expect((await changed.json()).customer).toMatchObject({ firstName: "Al", email: "a@b.co", country: null });
    expect(await code(await call(create, { key: team.key, body: {} }))).toEqual([400, "validation_failed"]);
    expect(await code(await call(create, { key: team.key, body: { email: "nope" } }))).toEqual([400, "validation_failed"]);
    expect(await code(await call(update, on(customer.id, { method: "PATCH", body: {} })))).toEqual([400, "invalid_request"]);
  });

  it("is gone everywhere once deleted", async () => {
    const { customer, subscription } = await fullCustomer("active");
    const response = await call(remove, on("ext-zelda", { method: "POST" }));
    // Deleting does not stop the subscription, so the answer names it.
    expect(await response.json()).toMatchObject({ ok: true, erased: false, liveSubscriptions: [subscription.id] });
    for (const id of ["ext-zelda", customer.id]) {
      expect((await call(read, on(id))).status).toBe(404);
      expect((await call(portalUrl, on(id))).status).toBe(404);
      expect((await call(update, on(id, { method: "PATCH", body: { email: "a@b.co" } }))).status).toBe(404);
      expect((await call(remove, on(id, { method: "POST" }))).status).toBe(404);
    }
    expect((await (await call(list, { key: team.key })).json()).customers).toEqual([]);
    signIn({ userId: await makeMember(team.id, "owner"), organizationId: team.id });
    expect(await (await call(exportCsv)).text()).not.toContain(PERSONAL.email);
  });

  it("hands over everything stored, without our secrets", async () => {
    const { invoice, payment } = await fullCustomer();
    const response = await call(exportOne, on("ext-zelda"));
    expect(response.status).toBe(200);
    expect(response.headers.get("content-disposition")).toContain("attachment");
    const text = await response.text();
    for (const value of [...Object.values(PERSONAL), "privatecrm", "privatereason"]) {
      expect(text).toContain(value);
    }
    expect(text).not.toContain(invoice.hostedToken);
    const data = JSON.parse(text);
    expect(data.payments[0].id).toBe(payment.id);
    expect(data.checkouts).toHaveLength(2);
    for (const name of ["wallets", "notificationPreferences", "refundRequests", "subscriptions", "invoices", "paymentRequests"]) {
      expect([name, data[name].length]).toEqual([name, 1]);
    }
  });

  it("leaves no personal data behind when erased, except on invoices", async () => {
    const { customer, payment } = await fullCustomer();
    const [left] = await db
      .select({ id: checkoutSessions.id })
      .from(checkoutSessions)
      .where(and(eq(checkoutSessions.organizationId, team.id), eq(checkoutSessions.customerId, "ext-zelda")));
    await db.insert(emailOutbox).values({
      organizationId: team.id,
      kind: "checkout-recovery",
      dedupeKey: `checkout-recovery:${left.id}`,
      recipient: PERSONAL.email,
      data: { sessionId: left.id },
    });
    const response = await call(remove, on("ext-zelda", { body: { erase: true } }));
    expect(await response.json()).toMatchObject({ ok: true, erased: true });

    // Every table that belongs to a team or a customer, whichever it is.
    const tables = await db.execute<{ table_name: string }>(
      sql`select distinct table_name from information_schema.columns
          where table_schema = 'public' and column_name in ('organization_id', 'customer_id', 'webhook_id')`,
    );
    const names = [...tables].map((row) => row.table_name).concat("customers");
    const secrets = [...Object.values(PERSONAL).filter((v) => v !== "NL"), "privatecrm", "privatereason", "ext-zelda"];
    const leaks: string[] = [];
    for (const name of new Set(names)) {
      const rows = await db.execute<{ row: string }>(
        sql`select t::text as row from ${sql.identifier(name)} t`,
      );
      const mine = [team.id, customer.id, payment.id];
      const text = [...rows].map((row) => row.row).filter((row) => mine.some((id) => row.includes(id))).join("\n");
      if (secrets.some((secret) => text.toLowerCase().includes(secret.toLowerCase()))) leaks.push(name);
    }
    expect(leaks).toEqual(["invoices"]);
    const [kept] = await db.select().from(payments).where(eq(payments.id, payment.id));
    expect(kept).toEqual(payment);
  }, 30_000);

  it("does not erase while a subscription can still charge", async () => {
    const { customer, subscription } = await fullCustomer("active");
    const erase = () => call(remove, on(customer.id, { body: { erase: true } }));
    const refused = await erase();
    expect(refused.status).toBe(409);
    expect(await refused.text()).toContain(subscription.id);
    const [same] = await db.select().from(customers).where(eq(customers.id, customer.id));
    expect(same).toEqual(customer);

    // Also after a plain delete, which is when somebody asks for it.
    await call(remove, on(customer.id, { method: "POST" }));
    await db.update(subscriptions).set({ status: "cancelled" }).where(eq(subscriptions.id, subscription.id));
    expect((await erase()).status).toBe(200);
  });

  describe("with a checkout that is still open", () => {
    const erase = () => call(remove, on("ext-zelda", { body: { erase: true } }));
    async function openCheckout(values: Partial<typeof checkoutSessions.$inferInsert>) {
      await makeCustomer(team, { ...PERSONAL, customerId: "ext-zelda" });
      const product = await makeProduct(team);
      const [session] = await db
        .insert(checkoutSessions)
        .values({
          organizationId: team.id,
          livemode: false,
          productId: product.id,
          customerId: "ext-zelda",
          merchantWallet: "0x1",
          amount: 1n,
          expiresAt: new Date(Date.now() + 3_600_000),
          ...values,
        })
        .returning();
      return async () =>
        (await db.select().from(checkoutSessions).where(eq(checkoutSessions.id, session.id)))[0];
    }

    it.each(["awaiting_currency", "active", "viewed", "abandoned"] as const)(
      "closes one that is %s",
      async (status) => {
        const load = await openCheckout({ status });
        expect((await erase()).status).toBe(200);
        // No customer id: a payment that still arrives makes a new customer.
        expect(await load()).toMatchObject({ status: "expired", customerId: null });
      },
    );

    it.each(["completed", "expired"] as const)("leaves one that is %s in its state", async (status) => {
      const load = await openCheckout({ status, relayTxHash: hex(32) });
      expect((await erase()).status).toBe(200);
      expect((await load()).status).toBe(status);
    });

    it("waits for a payment that is being sent", async () => {
      const load = await openCheckout({ status: "relaying", relayTxHash: hex(32) });
      expect(await code(await erase())).toEqual([409, "relay_in_flight"]);
      expect(await load()).toMatchObject({ status: "relaying", customerId: "ext-zelda" });

      // A request holds the lock, but has not stored its transaction yet.
      const locked = await load();
      await db
        .update(checkoutSessions)
        .set({ status: "viewed", relayTxHash: null, relayInFlightAt: new Date() })
        .where(eq(checkoutSessions.id, locked.id));
      expect(await code(await erase())).toEqual([409, "relay_in_flight"]);
      // That request died.
      await db
        .update(checkoutSessions)
        .set({ relayInFlightAt: new Date(Date.now() - 600_000) })
        .where(eq(checkoutSessions.id, locked.id));
      expect((await erase()).status).toBe(200);
      expect(await acquireRelayLock(db, locked.id).then(() => load())).toMatchObject({ status: "expired" });
    });

    // A trial locks the customer first and its checkout last, so waiting for
    // the customer while holding the checkout would end in a deadlock.
    it("does not wait for a customer whose trial is starting", async () => {
      await openCheckout({ status: "viewed", relayInFlightAt: new Date() });
      let done!: () => void;
      const held = new Promise<void>((resolve) => {
        done = resolve;
      });
      const trial = db.transaction(async (tx) => {
        await tx.select().from(customers).where(eq(customers.organizationId, team.id)).for("update");
        await held;
      });
      await new Promise((resolve) => setTimeout(resolve, 200));
      const answer = await Promise.race([
        erase().then(code),
        new Promise((resolve) => setTimeout(resolve, 2_000, "still waiting")),
      ]);
      done();
      await trial;
      expect(answer).toEqual([409, "relay_in_flight"]);
    });

    it("lets either the erasure or a payment start, not both", async () => {
      const load = await openCheckout({ status: "viewed" });
      const { id } = await load();
      let done!: () => void;
      const relay = db.transaction(async (tx) => {
        await acquireRelayLock(tx, id);
        await new Promise<void>((resolve) => {
          done = resolve;
        });
      });
      await new Promise((resolve) => setTimeout(resolve, 200));
      const erasing = erase();
      await new Promise((resolve) => setTimeout(resolve, 200));
      done();
      await relay;
      expect(await code(await erasing)).toEqual([409, "relay_in_flight"]);
    });
  });

  it("keeps a notice to the owner that is about somebody else", async () => {
    await fullCustomer();
    const notice = {
      organizationId: team.id,
      kind: "merchant-renewal-failed",
      dedupeKey: `merchant-renewal-failed:${hex(8)}:user_1`,
      recipient: PERSONAL.email,
      data: { line: "Pro, bob@example.com: the payment could not be collected" },
    };
    const [before] = await db.insert(emailOutbox).values(notice).returning();
    await call(remove, on("ext-zelda", { body: { erase: true } }));
    const [after] = await db.select().from(emailOutbox).where(eq(emailOutbox.id, before.id));
    expect(after).toEqual(before);
  });

  it("does not write to a customer who is erased in the same moment", async () => {
    const customer = await makeCustomer(team, { customerId: "ext-race" });
    let done!: () => void;
    const erasing = db.transaction(async (tx) => {
      await tx.update(customers).set({ deletedAt: new Date() }).where(eq(customers.id, customer.id));
      await new Promise<void>((resolve) => {
        done = resolve;
      });
    });
    await new Promise((resolve) => setTimeout(resolve, 200));
    const patching = call(update, on(customer.id, { method: "PATCH", body: { email: "back@example.com" } }));
    await new Promise((resolve) => setTimeout(resolve, 200));
    done();
    await erasing;
    expect((await patching).status).toBe(404);
    const [row] = await db.select().from(customers).where(eq(customers.id, customer.id));
    expect(row.email).toBeNull();
  });

  it("does not touch another customer, team or mode", async () => {
    await fullCustomer();
    const other = await makeTeam();
    const live = { ...team, livemode: true };
    const others = [
      await makeCustomer(team, { customerId: "ext-2", email: "two@example.com" }),
      await makeCustomer(other, { customerId: "ext-zelda", email: PERSONAL.email }),
      await makeCustomer(live, { customerId: "ext-zelda", email: PERSONAL.email }),
    ];
    await call(remove, on("ext-zelda", { body: { erase: true } }));
    for (const before of others) {
      const [after] = await db.select().from(customers).where(eq(customers.id, before.id));
      expect(after).toEqual(before);
    }
    for (const route of [read, exportOne, portalUrl]) {
      expect((await call(route, on(others[1].id))).status).toBe(404);
    }
  });

  it("lets only owners and admins delete, erase or export", async () => {
    const customer = await makeCustomer(team);
    signIn({ userId: await makeMember(team.id, "member"), organizationId: team.id });
    const params = { id: customer.id };
    expect((await call(remove, { params, body: { erase: true } })).status).toBe(403);
    expect((await call(exportOne, { params })).status).toBe(403);
    expect((await call(read, { params })).status).toBe(200);
  });

  // A new table or column with personal data must be added to the erasure.
  it("knows every column of a customer", () => {
    expect(Object.keys(getTableColumns(customers)).sort()).toEqual(
      ["country", "createdAt", "customerId", "deletedAt", "email", "firstName", "id", "lastName", "livemode",
        "metadata", "organizationId", "phone", "source", "taxId", "updatedAt", "walletAddress"],
    );
  });
});
