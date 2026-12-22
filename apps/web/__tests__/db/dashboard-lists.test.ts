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
  type Team,
  TEST_DB,
} from "./setup";
import { invoices, payments, refunds } from "@paylix/db/schema";
import { and } from "drizzle-orm";
import { beforeAll, describe, expect, it } from "vitest";
import { GET as exportPayments } from "@/app/(dashboard)/payments/export/route";
import EditProductPage from "@/app/(dashboard)/products/[id]/edit/page";
import { paymentFilter } from "@/app/(dashboard)/payments/filters";
import { readListPage } from "@/lib/list-page";
import { orgScope } from "@/lib/org-scope";

const on = (day: string) => new Date(`${day}T12:00:00Z`);

describe.skipIf(!TEST_DB)("the payments list and its file", () => {
  let team: Team;
  let ids: Record<"old" | "refunded" | "pending" | "taxed", string>;

  beforeAll(async () => {
    team = await makeTeam();
    signIn({ userId: await makeMember(team.id, "member"), organizationId: team.id });
    const pro = await makeProduct(team, { name: "Pro 100%" });
    const ann = await makeCustomer(team, { email: "ann@example.com", firstName: "=Ann" });
    const bob = await makeCustomer(team, { customerId: "bob_1" });
    const old = await makePayment(team, pro.id, ann.id, { createdAt: on("2025-12-31"), fee: 5 });
    const taxed = await makePayment(team, (await makeProduct(team, { name: "Basic" })).id, bob.id, {
      createdAt: on("2026-01-01"),
      amount: 1219,
      fee: 6,
      taxCents: 219,
    });
    const refunded = await makePayment(team, pro.id, bob.id, {
      createdAt: on("2026-01-31"),
      amount: 2000,
      fee: 10,
      taxCents: 400,
      refundedCents: 500,
    });
    const pending = await makePayment(team, pro.id, ann.id, {
      createdAt: on("2026-01-15"),
      status: "pending",
    });
    await db.insert(refunds).values({
      paymentId: refunded.id,
      organizationId: team.id,
      livemode: false,
      amount: 500,
      txHash: hex(32),
      networkKey: "base-sepolia",
      status: "confirmed",
      createdAt: on("2026-02-01"),
    });
    await db.insert(invoices).values({
      organizationId: team.id,
      livemode: false,
      paymentId: taxed.id,
      customerId: bob.id,
      number: "INV-000042",
      hostedToken: hex(16),
      subtotalCents: 1000,
      totalCents: 1219,
    });
    const other = await makeTeam();
    await makePayment(other, (await makeProduct(other)).id, (await makeCustomer(other)).id);
    ids = { old: old.id, refunded: refunded.id, pending: pending.id, taxed: taxed.id };
  });

  async function list(query: Record<string, string>) {
    const page = await readListPage(
      "/payments",
      Promise.resolve(query),
      payments,
      orgScope(payments, { organizationId: team.id, livemode: false }),
    );
    const found = await db
      .select({ id: payments.id })
      .from(payments)
      .where(
        and(
          paymentFilter({ organizationId: team.id, livemode: false }, page.q, page.params.get("status")),
          page.page.where,
        ),
      )
      .orderBy(...page.page.orderBy)
      .limit(page.page.limit + 1);
    const { rows, paging } = page.finish(found);
    const names = Object.entries(ids);
    return { found: rows.map((r) => names.find(([, id]) => id === r.id)?.[0]), paging };
  }

  it("finds payments by customer, product, invoice, transaction and state", async () => {
    expect((await list({})).found).toEqual(["refunded", "pending", "taxed", "old"]);
    expect((await list({ q: "ANN@" })).found).toEqual(["pending", "old"]);
    expect((await list({ q: "bob_" })).found).toEqual(["refunded", "taxed"]);
    expect((await list({ q: "100%" })).found).toEqual(["refunded", "pending", "old"]);
    expect((await list({ q: "%" })).found).toEqual(["refunded", "pending", "old"]);
    expect((await list({ q: "000042" })).found).toEqual(["taxed"]);
    expect((await list({ q: ids.old })).found).toEqual(["old"]);
    expect((await list({ status: "refunded" })).found).toEqual(["refunded"]);
    expect((await list({ status: "pending" })).found).toEqual(["pending"]);
  });

  it("includes both days of a range and survives an address nobody can answer", async () => {
    expect((await list({ from: "2026-01-01", to: "2026-01-31" })).found).toEqual([
      "refunded",
      "pending",
      "taxed",
    ]);
    const odd = { from: "2026-02-31x", to: "nonsense", starting_after: "gone", q: "\0" };
    expect(await list(odd)).toMatchObject({
      found: ["refunded", "pending", "taxed", "old"],
      paging: { olderHref: null, newestHref: null },
    });
  });

  it("continues after the last row and keeps the filters", async () => {
    const next = await list({ q: "a", status: "confirmed", starting_after: ids.taxed });
    expect(next.found).toEqual(["old"]);
    expect(next.paging.newestHref).toBe("/payments?q=a&status=confirmed");
  });

  async function file(query = "") {
    const res = await call(exportPayments, { path: `/payments/export${query}` });
    expect(res.status).toBe(200);
    const [head, ...lines] = (await res.text()).trim().split("\r\n");
    return lines.map((line) => {
      const cells = line.split(",");
      return Object.fromEntries(head.split(",").map((name, i) => [name, cells[i]]));
    });
  }

  it("writes one row per payment and refund, which add up to the database", async () => {
    const rows = await file();
    expect(rows.map((r) => [r.date.slice(0, 10), r.type, r.gross, r.fee, r.tax, r.net])).toEqual([
      ["2025-12-31", "payment", "10", "0.05", "0", "9.95"],
      ["2026-01-01", "payment", "12.19", "0.06", "2.19", "12.13"],
      ["2026-01-31", "payment", "20", "0.1", "4", "19.9"],
      ["2026-02-01", "refund", "-5", "0", "-1", "-5"],
    ]);
    expect(rows[1]).toMatchObject({ customer: "bob_1", token: "USDC", invoice: "INV-000042" });
    const january = await file("?from=2026-01-01&to=2026-01-31");
    expect(january.map((r) => r.gross)).toEqual(["12.19", "20"]);
    expect((await file("?from=2026-02-01")).map((r) => r.type)).toEqual(["refund"]);
    expect((await file("?q=bob_1")).length).toBe(3);
  });

  it("holds what the state above the list says", async () => {
    expect((await file("?status=refunded")).map((r) => r.type)).toEqual(["payment", "refund"]);
  });

  it("splits the tax over several refunds without losing a cent", async () => {
    const shop = await makeTeam();
    signIn({ userId: await makeMember(shop.id, "member"), organizationId: shop.id });
    const sold = await makePayment(shop, (await makeProduct(shop)).id, (await makeCustomer(shop)).id, {
      amount: 1000,
      taxCents: 167,
      refundedCents: 1000,
      createdAt: on("2026-03-01"),
    });
    const part = (amount: number, status: "confirmed" | "failed", day: string) => ({
      paymentId: sold.id,
      organizationId: shop.id,
      livemode: false,
      amount,
      status,
      txHash: hex(32),
      networkKey: "base-sepolia",
      createdAt: on(day),
    });
    await db
      .insert(refunds)
      .values([
        part(500, "confirmed", "2026-03-02"),
        part(300, "failed", "2026-03-03"),
        part(500, "confirmed", "2026-03-04"),
      ]);
    expect((await file()).map((r) => r.tax)).toEqual(["1.67", "-0.84", "-0.83"]);
    // A file that starts later still knows of the first one.
    expect((await file("?from=2026-03-04")).map((r) => r.tax)).toEqual(["-0.83"]);
  });

  it("refuses a visitor", async () => {
    signIn(null);
    expect((await call(exportPayments, { path: "/payments/export" })).status).toBe(401);
  });
});

describe.skipIf(!TEST_DB)("the product form", () => {
  it("gets everything it writes back, so saving a new name erases nothing", async () => {
    const team = await makeTeam();
    signIn({ userId: await makeMember(team.id, "member"), organizationId: team.id });
    const kept = {
      taxRateBps: 1900,
      taxLabel: "VAT",
      reverseChargeEligible: true,
      allowQuantity: true,
      minQuantity: 2,
      maxQuantity: 9,
    };
    const product = await makeProduct(team, kept);
    const page = await EditProductPage({ params: Promise.resolve({ id: product.id }) });
    expect(page.props.product).toMatchObject(kept);
  });

  it("opens neither hidden products nor broken addresses", async () => {
    const team = await makeTeam();
    signIn({ userId: await makeMember(team.id, "member"), organizationId: team.id });
    const hidden = await makeProduct(team, { isInternal: true });
    for (const id of [hidden.id, "nonsense"]) {
      await expect(EditProductPage({ params: Promise.resolve({ id }) })).rejects.toThrow(
        /NEXT_HTTP_ERROR_FALLBACK;404/,
      );
    }
  });
});
