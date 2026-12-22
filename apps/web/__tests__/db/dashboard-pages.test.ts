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
import {
  blocklistEntries,
  checkoutSessions,
  coupons,
  customers,
  invoices,
  merchantPayoutWallets,
  merchantProfiles,
  paymentLinks,
  payments,
  productPrices,
  refundRequests,
  subscriptions,
} from "@paylix/db/schema";
import { eq, sql } from "drizzle-orm";
import { GET as exportCustomers } from "@/app/api/customers/export/route";
import { GET as exportInvoices } from "@/app/api/invoices/export/route";
import { GET as exportSubscriptions } from "@/app/api/subscriptions/export/route";
import { beforeAll, describe, expect, it, vi } from "vitest";

vi.hoisted(() => {
  process.env.NEXT_PUBLIC_NETWORK = "base-sepolia";
  process.env.BASE_SEPOLIA_RPC_URL = "http://127.0.0.1:1";
  process.env.BASE_SEPOLIA_PAYMENT_VAULT = `0x${"11".repeat(20)}`;
  process.env.BASE_SEPOLIA_SUBSCRIPTION_MANAGER = `0x${"22".repeat(20)}`;
  process.env.NEXT_PUBLIC_MOCK_USDC_ADDRESS = `0x${"33".repeat(20)}`;
});
// Only what asks the chain is replaced.
vi.mock("@/lib/contract-version", () => ({ areContractsCurrent: async () => true }));
vi.mock("@/lib/accepted-tokens", () => ({ isTokenAccepted: async () => true }));
vi.mock("@/app/api/_shared/platform-fee", async (original) => ({
  ...(await original<object>()),
  getPlatformFeeBps: async () => 50n,
}));

import BlocklistPage from "@/app/(dashboard)/blocklist/page";
import CheckoutLinksPage from "@/app/(dashboard)/checkout-links/page";
import CouponsPage from "@/app/(dashboard)/coupons/page";
import CustomerPage from "@/app/(dashboard)/customers/[id]/page";
import CustomersPage from "@/app/(dashboard)/customers/page";
import InvoicesPage from "@/app/(dashboard)/invoices/page";
import PaymentLinksPage from "@/app/(dashboard)/payment-links/page";
import RefundRequestsPage from "@/app/(dashboard)/refund-requests/page";
import { POST as createLink } from "@/app/api/checkout-links/route";

type ListPage = (props: {
  searchParams: Promise<Record<string, string>>;
}) => Promise<{ props: Record<string, never> }>;

describe.skipIf(!TEST_DB)("the merchant pages", () => {
  let team: Team;
  let owner: string;
  let member: string;
  let ann: Awaited<ReturnType<typeof makeCustomer>>;
  let gone: Awaited<ReturnType<typeof makeCustomer>>;
  let product: Awaited<ReturnType<typeof makeProduct>>;

  // The props differ per page, so they are as loose as parsed JSON.
  const open = async (
    page: unknown,
    query: Record<string, string> = {},
  ): Promise<ReturnType<typeof JSON.parse>> =>
    (await (page as ListPage)({ searchParams: Promise.resolve(query) })).props;
  const as = (userId: string) => signIn({ userId, organizationId: team.id });

  /** One of everything in a team. */
  async function fill(to: Team) {
    const sold = await makeProduct(to, { name: "Pro" });
    const buyer = await makeCustomer(to, { email: "ann@example.com", firstName: "Ann", lastName: "Lee" });
    const payment = await makePayment(to, sold.id, buyer.id, { amount: 2000, refundedCents: 500 });
    await makePayment(to, sold.id, buyer.id, { amount: 700, status: "pending" });
    const own = { organizationId: to.id, livemode: false };
    await db.insert(coupons).values({ ...own, code: "SPRING", type: "percent", percentOff: 5, duration: "once" });
    await db.insert(blocklistEntries).values({ ...own, type: "country", value: "XX" });
    await db.insert(refundRequests).values({ ...own, paymentId: payment.id, customerId: buyer.id, amount: 100 });
    await db.insert(invoices).values({
      ...own,
      paymentId: payment.id,
      customerId: buyer.id,
      customerEmail: "ann@example.com",
      number: "INV-000007",
      hostedToken: hex(16),
      subtotalCents: 2000,
      totalCents: 2000,
    });
    const [link] = await db
      .insert(paymentLinks)
      .values({ ...own, productId: sold.id, name: "Bio", maxRedemptions: 5, redemptionCount: 99 })
      .returning();
    const session = {
      ...own,
      productId: sold.id,
      merchantWallet: `0x${"11".repeat(20)}`,
      paymentLinkId: link.id,
      amount: 1_000_000n,
      networkKey: "base-sepolia",
      tokenSymbol: "USDC",
    };
    const later = new Date(Date.now() + 3_600_000);
    const row = (status: "completed" | "active" | "viewed" | "awaiting_currency", expiresAt = later) => ({
      ...session,
      status,
      expiresAt,
      clientSecret: hex(16),
      ...(status === "awaiting_currency" ? { networkKey: null, tokenSymbol: null, amount: 0n } : {}),
    });
    await db
      .insert(checkoutSessions)
      .values([row("completed"), row("viewed", new Date(0)), row("active"), row("awaiting_currency")]);
    return { sold, buyer };
  }

  beforeAll(async () => {
    team = await makeTeam();
    owner = await makeMember(team.id, "owner");
    member = await makeMember(team.id, "member");
    as(owner);
    ({ sold: product, buyer: ann } = await fill(team));
    gone = await makeCustomer(team, { deletedAt: new Date(), email: "gone@example.com" });
    // What another team has must never show up in the counts below.
    await fill(await makeTeam());
  });

  it("shows a team its own rows and nobody else's", async () => {
    for (const page of [CouponsPage, BlocklistPage, RefundRequestsPage, InvoicesPage, PaymentLinksPage]) {
      expect((await open(page)).rows).toHaveLength(1);
    }
    expect((await open(CheckoutLinksPage)).rows).toHaveLength(4);
  });

  it("searches", async () => {
    expect((await open(CouponsPage, { q: "spr" })).rows).toHaveLength(1);
    expect((await open(CouponsPage, { q: "s%g" })).rows).toHaveLength(0);
    expect((await open(InvoicesPage, { q: "000007" })).rows).toHaveLength(1);
    expect((await open(InvoicesPage, { q: "000008" })).rows).toHaveLength(0);
    expect((await open(PaymentLinksPage, { q: "pro" })).rows).toHaveLength(1);
    expect((await open(RefundRequestsPage, { status: "approved" })).rows).toHaveLength(0);
  });

  it("counts the payments of a link, not its visits", async () => {
    const [link] = (await open(PaymentLinksPage)).rows;
    expect(link.paid).toBe(1);
    expect(link.url).toMatch(/\/pay\/[0-9a-f-]{36}$/);
  });

  it("shows no amount without a currency, and an unpaid old checkout as expired", async () => {
    const rows: { status: string; amount: string | null }[] = (await open(CheckoutLinksPage)).rows;
    expect(rows.map((r) => r.status).sort()).toEqual([
      "active",
      "awaiting_currency",
      "completed",
      "expired",
    ]);
    expect(rows.find((r) => r.status === "awaiting_currency")?.amount).toBeNull();
    expect(rows.find((r) => r.status === "active")?.amount).toBe("1.00 USDC");
  });

  it("offers only owners and admins what only they may do", async () => {
    expect((await open(BlocklistPage)).canManage).toBe(true);
    as(member);
    expect((await open(BlocklistPage)).canManage).toBe(false);
    expect((await open(RefundRequestsPage)).canDecide).toBe(false);
    as(owner);
  });

  it("lists customers with what they really paid, in groups", async () => {
    const { rows } = await open(CustomersPage);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ name: "Ann Lee", spentCents: 1500, paymentCount: 2, states: [] });
    expect(rows[0].lastPayment).toBeInstanceOf(Date);
    const names = async (query: Record<string, string>) =>
      (await open(CustomersPage, query)).rows.map((r: { email: string }) => r.email);
    expect(await names({ q: "ann lee" })).toEqual(["ann@example.com"]);
    expect(await names({ group: "one-time" })).toEqual(["ann@example.com"]);
    expect(await names({ group: "subscribers" })).toEqual([]);
    expect(await names({ group: "deleted" })).toEqual(["gone@example.com"]);
    const plan = await makeProduct(team, { type: "subscription", billingInterval: "monthly" });
    const [sub] = await db
      .insert(subscriptions)
      .values({
        productId: plan.id,
        organizationId: team.id,
        livemode: false,
        customerId: ann.id,
        subscriberAddress: "",
        contractAddress: "",
        networkKey: "",
        tokenSymbol: "",
        status: "past_due",
      })
      .returning();
    expect(await names({ group: "past-due" })).toEqual(["ann@example.com"]);
    // Late or paused is still a subscriber.
    for (const status of ["past_due", "paused", "trialing"] as const) {
      await db.update(subscriptions).set({ status }).where(eq(subscriptions.id, sub.id));
      expect(await names({ group: "one-time" }), status).toEqual([]);
    }
    // Nothing they paid: one payment is not there yet, the other was free.
    const looker = await makeCustomer(team, { email: "looker@example.com" });
    await makePayment(team, product.id, looker.id, { amount: 700, status: "pending" });
    await makePayment(team, product.id, looker.id, { amount: 0 });
    expect(await names({ group: "one-time" })).toEqual([]);
    await db.delete(payments).where(eq(payments.customerId, looker.id));
    await db.delete(customers).where(eq(customers.id, looker.id));
    await db.update(subscriptions).set({ status: "active" }).where(eq(subscriptions.id, sub.id));
    expect(await names({ group: "subscribers" })).toEqual(["ann@example.com"]);
    expect(await names({ group: "one-time" })).toEqual([]);
  });

  it("opens one customer, and answers 404 for a stranger's or a broken address", async () => {
    const view = async (id: string) =>
      (await CustomerPage({ params: Promise.resolve({ id }) })).props;
    const mine = await view(ann.id);
    expect(mine.payments).toHaveLength(2);
    expect(mine.invoices).toHaveLength(1);
    expect((await view(gone.id)).customer.deletedAt).toBeInstanceOf(Date);
    const stranger = await makeCustomer(await makeTeam());
    await expect(view(stranger.id)).rejects.toThrow(/404|NOT_FOUND/);
    await expect(view("nope")).rejects.toThrow(/404|NOT_FOUND/);
  });

  it("writes files without an end, with the filters of the page", async () => {
    const crowd = await makeTeam();
    signIn({ userId: await makeMember(crowd.id, "owner"), organizationId: crowd.id });
    // More than two batches, many in the same microsecond.
    await db.execute(sql`insert into customers (organization_id, livemode, customer_id, created_at)
      select ${crowd.id}, false, 'c' || n, timestamptz '2026-01-01' + (n / 700) * interval '1 microsecond'
      from generate_series(1, 10500) n`);
    const lines = async (route: unknown, query = "") => {
      const res = await call(route as typeof exportInvoices, { path: `/export${query}` });
      expect(res.status).toBe(200);
      return (await res.text()).trim().split("\r\n");
    };
    const ids = (await lines(exportCustomers)).slice(1).map((line) => line.split(",")[0]);
    expect(ids).toHaveLength(10_500);
    expect(new Set(ids).size).toBe(10_500);
    as(owner);
    expect(await lines(exportInvoices)).toHaveLength(2);
    expect(await lines(exportInvoices, "?q=000007")).toHaveLength(2);
    expect(await lines(exportInvoices, "?q=000008")).toHaveLength(1);
    expect(await lines(exportInvoices, "?to=2020-01-01")).toHaveLength(1);
    await db.update(subscriptions).set({ metadata: { b: "2", a: "1" } }).where(eq(subscriptions.organizationId, team.id));
    const [head, row] = await lines(exportSubscriptions);
    expect(head).toMatch(/metadata\.a,metadata\.b$/);
    expect(row).toMatch(/,1,2$/);
    const page = await open(InvoicesPage, { q: "x", from: "2026-01-01", starting_after: "gone" });
    expect(page.exportHref).toBe("/api/invoices/export?q=x&from=2026-01-01");
  });

  it("lets the buyer pick when a product has several prices", async () => {
    await db.insert(merchantProfiles).values({
      organizationId: team.id,
      country: "NL",
      defaultPayoutWallet: `0x${"aa".repeat(20)}`,
    });
    await db
      .insert(merchantPayoutWallets)
      .values({ organizationId: team.id, networkKey: "base-sepolia", walletAddress: null });
    const make = async () => {
      const res = await call(createLink, { body: { productId: product.id } });
      expect(res.status).toBe(201);
      const { id } = await res.json();
      return (await db.select().from(checkoutSessions).where(eq(checkoutSessions.id, id)))[0].status;
    };
    const price = { productId: product.id, networkKey: "base-sepolia", livemode: false };
    await db
      .insert(productPrices)
      .values({ ...price, tokenSymbol: "USDC", amount: 5_000_000n })
      .onConflictDoNothing();
    expect(await make()).toBe("active");
    await db.insert(productPrices).values({ ...price, tokenSymbol: "PYUSD", amount: 5_000_000n });
    expect(await make()).toBe("awaiting_currency");
  });
});
