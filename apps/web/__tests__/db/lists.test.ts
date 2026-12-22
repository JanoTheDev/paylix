// First: it sets the database address before anything opens a connection.
import {
  call,
  db,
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
  blocklistEntries,
  checkoutSessions,
  customers,
  invoices,
  payments,
  products,
  refundRequests,
  refunds,
} from "@paylix/db/schema";
import { eq, sql } from "drizzle-orm";
import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import { readJsonBody } from "@/app/api/_shared/http";
import { GET as listBlocklist } from "@/app/api/blocklist/route";
import { GET as listCustomerInvoices } from "@/app/api/customers/[id]/invoices/route";
import { GET as readCustomer } from "@/app/api/customers/[id]/route";
import { POST as createCustomer, GET as listCustomers } from "@/app/api/customers/route";
import { GET as readInvoice } from "@/app/api/invoices/[id]/route";
import { GET as listInvoices } from "@/app/api/invoices/route";
import { GET as readPayment } from "@/app/api/payments/[id]/route";
import { GET as exportPayments } from "@/app/api/payments/export/route";
import { GET as listPayments } from "@/app/api/payments/route";
import { GET as readProduct } from "@/app/api/products/[id]/route";
import { GET as listProducts } from "@/app/api/products/route";
import { GET as listRefundRequests } from "@/app/api/refund-requests/route";
import { GET as listRefunds } from "@/app/api/refunds/route";
import { __clearAllBuckets } from "@/lib/rate-limit";

const ROWS = 101;

describe.skipIf(!TEST_DB)("lists", () => {
  let team: Team;
  let other: Team;
  let buyer: typeof customers.$inferSelect;

  /** 101 rows in every list. Many share a moment, as rows written in one transaction do. */
  async function fill(target: Team) {
    const product = await makeProduct(target);
    const customer = await makeCustomer(target, { customerId: "alice", email: "alice@example.com" });
    const many = Array.from({ length: ROWS }, (_, i) => i);
    const at = (i: number) => sql`timestamptz '2026-03-01 00:00:00.123456+00' + ${Math.floor(i / 7)} * interval '1 microsecond'`;
    const base = { organizationId: target.id, livemode: target.livemode };
    await db.insert(products).values(
      many.slice(1).map((i) => ({ ...base, name: `p${i}`, type: "one_time" as const, createdAt: at(i) })),
    );
    await db.insert(customers).values(
      many.slice(1).map((i) => ({ ...base, customerId: `c${i}`, createdAt: at(i) })),
    );
    await db.insert(blocklistEntries).values(
      many.map((i) => ({ ...base, type: "email" as const, value: `${i}@x.com`, createdAt: at(i) })),
    );
    const paid = await db
      .insert(payments)
      .values(
        many.map((i) => ({
          ...base,
          productId: product.id,
          customerId: customer.id,
          amount: 100,
          status: i % 2 ? ("confirmed" as const) : ("pending" as const),
          chain: "base-sepolia",
          createdAt: at(i),
        })),
      )
      .returning({ id: payments.id });
    await db.insert(invoices).values(
      paid.map(({ id }, i) => ({
        ...base,
        paymentId: id,
        customerId: customer.id,
        hostedToken: `t_${id}`,
        number: `INV-${i}`,
        subtotalCents: 100,
        totalCents: 100,
        issuedAt: at(i),
      })),
    );
    await db.insert(refunds).values(
      paid.map(({ id }, i) => ({
        ...base,
        paymentId: id,
        amount: 1,
        txHash: `0x${id.replaceAll("-", "")}`,
        networkKey: "base-sepolia",
        createdAt: at(i),
      })),
    );
    await db.insert(refundRequests).values(
      paid.map(({ id }, i) => ({
        ...base,
        paymentId: id,
        customerId: customer.id,
        amount: 1,
        status: i % 2 ? ("declined" as const) : ("pending" as const),
        createdAt: at(i),
      })),
    );
    return customer;
  }

  beforeAll(async () => {
    [team, other] = [await makeTeam(), await makeTeam()];
    buyer = await fill(team);
    await fill(other);
  });
  beforeEach(() => {
    __clearAllBuckets();
    signIn(null);
  });

  const LISTS = [
    { name: "products", handler: listProducts },
    { name: "customers", handler: listCustomers, key: "customers" },
    { name: "payments", handler: listPayments },
    { name: "refunds", handler: listRefunds, key: "refunds" },
    { name: "refund requests", handler: listRefundRequests },
    { name: "invoices", handler: listInvoices, key: "invoices" },
    { name: "a customer's invoices", handler: listCustomerInvoices, key: "invoices", id: "alice" },
    { name: "blocklist", handler: listBlocklist },
  ];

  const get = async (list: (typeof LISTS)[number], query: string, target = team) => {
    const response = await call(list.handler, {
      key: target.key,
      path: `/api/list?${query}`,
      params: list.id ? { id: list.id } : {},
    });
    const body = await response.json();
    return {
      status: response.status,
      rows: (list.key ? body[list.key] : body) as { id: string }[],
      hasMore: response.headers.get("x-paylix-has-more"),
      body,
    };
  };

  describe.each(LISTS)("$name", (list) => {
    it("pages through 101 rows without a gap or a repeat", async () => {
      const seen: string[] = [];
      let cursor = "";
      for (let page = 0; page < 10; page++) {
        const { rows, hasMore, body } = await get(list, `limit=40${cursor}`);
        seen.push(...rows.map((row) => row.id));
        if (list.key) expect(String(body.has_more)).toBe(hasMore);
        if (hasMore === "false") break;
        cursor = `&starting_after=${rows[rows.length - 1].id}`;
      }
      expect(seen).toHaveLength(ROWS);
      expect(new Set(seen).size).toBe(ROWS);
    });

    it("refuses bad paging, and a cursor from another team", async () => {
      const foreign = (await get(list, "limit=1", other)).rows[0].id;
      for (const query of [
        "limit=-5",
        "limit=0",
        "limit=1.5",
        "limit=abc",
        "limit=",
        "starting_after=abc",
        "starting_after=",
        `starting_after=${foreign}`,
        "created_after=yesterday",
        "created_before=2026-13-45",
        "created_after=0000-01-01",
        "created_after=9999-12-31T23:59:59-12:00",
        "limit=5&note=%00",
      ]) {
        expect([query, (await get(list, query)).status]).toEqual([query, 400]);
      }
    });

    it("filters by date, the end not included", async () => {
      const inside = await get(list, "created_after=2026-03-01&created_before=2026-03-02T00:00:00Z&limit=100");
      expect(inside.rows.length).toBeGreaterThanOrEqual(ROWS - 1);
      expect((await get(list, "created_before=2026-03-01")).rows).toEqual([]);
    });
  });

  it("filters payments and refund requests by status, and refuses unknown ones", async () => {
    const [, , paymentList, , requestList] = LISTS;
    expect((await get(paymentList, "status=confirmed")).rows).toHaveLength(50);
    expect((await get(paymentList, "status=nope")).status).toBe(400);
    expect((await get(requestList, "status=pending")).rows).toHaveLength(51);
    expect((await get(requestList, "status=nope")).status).toBe(400);
  });

  it("finds payments by the merchant's customer id or ours", async () => {
    const [, , paymentList] = LISTS;
    for (const id of ["alice", buyer.id]) {
      expect((await get(paymentList, `customerId=${id}`)).rows).toHaveLength(100);
    }
    expect((await get(paymentList, "customerId=bob")).rows).toEqual([]);
  });

  it("uses one metadata rule for reading, listing and filtering", async () => {
    const mine = await makeTeam();
    const product = await makeProduct(mine);
    const customer = await makeCustomer(mine);
    const payment = await makePayment(mine, product.id, customer.id, {
      metadata: { order: "new", own: "1" },
    });
    // Two checkouts for one payment must not double it.
    const older: Record<string, string>[] = [{ order: "old", cart: "7" }, { order: "older" }];
    for (const metadata of older) {
      await db.insert(checkoutSessions).values({
        organizationId: mine.id,
        livemode: false,
        productId: product.id,
        merchantWallet: "0x1",
        amount: 1n,
        metadata,
        paymentId: payment.id,
        expiresAt: new Date(),
      });
    }
    const expected = { order: "new", own: "1", cart: "7" };
    const read = await call(readPayment, { key: mine.key, params: { id: payment.id } });
    expect((await read.json()).metadata).toEqual(expected);
    const [, , paymentList] = LISTS;
    for (const [key, value] of Object.entries(expected)) {
      const { rows } = await get(paymentList, `metadata[${key}]=${value}`, mine);
      expect(rows).toMatchObject([{ id: payment.id, metadata: expected }]);
    }
    expect((await get(paymentList, "metadata[order]=old", mine)).rows).toEqual([]);
    const all = Object.entries(expected).map(([key, value]) => `metadata[${key}]=${value}`);
    expect((await get(paymentList, all.join("&"), mine)).rows).toHaveLength(1);
    expect((await get(paymentList, `${all.join("&")}&metadata[own]=2`, mine)).status).toBe(400);
    const many = Array.from({ length: 11 }, (_, i) => `metadata[k${i}]=1`).join("&");
    expect((await get(paymentList, many, mine)).status).toBe(400);

    signIn({ userId: await makeMember(mine.id, "owner"), organizationId: mine.id });
    const csv = await (await call(exportPayments)).text();
    expect(csv).toContain("metadata.cart");
  });

  it("shows the merchant's own customer id on refund requests", async () => {
    const [, , , , requestList] = LISTS;
    expect((await get(requestList, "limit=1")).rows).toMatchObject([{ customerId: "alice" }]);
  });

  it("keeps the mail server's words out of an invoice", async () => {
    const [invoice] = await db.select().from(invoices).where(eq(invoices.organizationId, team.id)).limit(1);
    const read = await call(readInvoice, { key: team.key, params: { id: invoice.id } });
    expect(Object.keys((await read.json()).invoice)).not.toContain("emailError");
  });

  it("answers 400 or 404 to characters Postgres cannot store", async () => {
    const [, , paymentList] = LISTS;
    expect((await get(paymentList, "customerId=a%00b")).status).toBe(400);
    expect((await get(paymentList, "metadata[a]=%00")).status).toBe(400);
    expect((await call(readCustomer, { key: team.key, params: { id: "a\0b" } })).status).toBe(404);
    for (const bad of ["a\0b", "a\ud800b"]) {
      for (const body of [{ firstName: bad }, { firstName: "A", metadata: { [bad]: "x" } }]) {
        expect((await call(createCustomer, { key: team.key, body })).status).toBe(400);
      }
    }
    const deep = new Request("http://test/api/customers", {
      method: "POST",
      body: "[".repeat(100_000) + "]".repeat(100_000),
    });
    const parsed = await readJsonBody(deep);
    expect(parsed.ok ? 200 : parsed.response.status).toBe(400);
    // Text that only looks like the escape, and a real pair, are fine.
    const fine = { firstName: "a\\u0000 😀" };
    const created = await call(createCustomer, { key: team.key, body: fine });
    expect((await created.json()).customer).toMatchObject(fine);
  });

  it("keeps the old offset on products", async () => {
    const [productList] = LISTS;
    const all = (await get(productList, "limit=200")).rows;
    expect(all).toHaveLength(ROWS);
    expect((await get(productList, "limit=10&offset=95")).rows).toEqual(all.slice(95));
    expect((await get(productList, "offset=-1")).status).toBe(400);
  });

  it("leaves out hidden products", async () => {
    const mine = await makeTeam();
    const hidden = await makeProduct(mine, { isInternal: true });
    const [productList] = LISTS;
    expect((await get(productList, "", mine)).rows).toEqual([]);
    expect((await call(readProduct, { key: mine.key, params: { id: hidden.id } })).status).toBe(404);
  });

  it("answers 404 for ids of another team, the other mode, or that are no ids", async () => {
    const live = await makeTeam(true);
    const [payment] = await db.select().from(payments).where(eq(payments.organizationId, team.id)).limit(1);
    const [invoice] = await db.select().from(invoices).where(eq(invoices.organizationId, team.id)).limit(1);
    const [product] = await db.select().from(products).where(eq(products.organizationId, team.id)).limit(1);
    for (const [handler, id] of [
      [readPayment, payment.id],
      [readInvoice, invoice.id],
      [readProduct, product.id],
    ] as const) {
      expect((await call(handler, { key: team.key, params: { id } })).status).toBe(200);
      for (const key of [other.key, live.key]) {
        expect((await call(handler, { key, params: { id } })).status).toBe(404);
      }
      expect((await call(handler, { key: team.key, params: { id: "pay_abc123" } })).status).toBe(404);
    }
  });
});
