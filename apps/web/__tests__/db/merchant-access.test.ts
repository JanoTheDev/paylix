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
} from "./setup";
import { invoices, refundRequests, refunds, webhooks } from "@paylix/db/schema";
import { eq } from "drizzle-orm";
import { beforeAll, describe, expect, it, vi } from "vitest";

vi.hoisted(() => {
  process.env.NEXT_PUBLIC_NETWORK = "base-sepolia";
  process.env.BASE_SEPOLIA_RPC_URL = "http://127.0.0.1:1";
  process.env.BASE_SEPOLIA_PAYMENT_VAULT = `0x${"11".repeat(20)}`;
  process.env.BASE_SEPOLIA_SUBSCRIPTION_MANAGER = `0x${"22".repeat(20)}`;
  process.env.NEXT_PUBLIC_MOCK_USDC_ADDRESS = `0x${"33".repeat(20)}`;
});

import CustomerPage from "@/app/(dashboard)/customers/[id]/page";
import InvoicePage from "@/app/(dashboard)/invoices/[id]/page";
import RefundPage from "@/app/(dashboard)/payments/[id]/refund/page";
import EditProductPage from "@/app/(dashboard)/products/[id]/edit/page";
import { GET as refundState } from "@/app/(dashboard)/payments/[id]/refund/state/route";
import WebhookPage from "@/app/(dashboard)/webhooks/[id]/page";

type Open = (id: string) => Promise<unknown>;
type DetailPage = (props: {
  params: Promise<{ id: string }>;
  searchParams: Promise<Record<string, string>>;
}) => Promise<unknown>;

const opener =
  (page: unknown, query: Record<string, string> = {}): Open =>
  (id) =>
    (page as DetailPage)({ params: Promise.resolve({ id }), searchParams: Promise.resolve(query) });

describe.skipIf(!TEST_DB)("the pages of one thing", () => {
  let team: Awaited<ReturnType<typeof makeTeam>>;
  let teamId: string;
  let owner: string;
  let member: string;
  let paymentId: string;
  let requestId: string;
  let pages: [name: string, open: Open, id: string, live: string][];

  beforeAll(async () => {
    team = await makeTeam();
    teamId = team.id;
    owner = await makeMember(teamId, "owner");
    member = await makeMember(teamId, "member");
    /** One of everything, in test or in live mode. */
    const fill = async (livemode: boolean) => {
      const own = { organizationId: teamId, livemode };
      const wallets = { fromAddress: `0x${"aa".repeat(20)}`, toAddress: `0x${"bb".repeat(20)}` };
      const product = await makeProduct(team, { livemode });
      const customer = await makeCustomer(team, { livemode });
      const payment = await makePayment(team, product.id, customer.id, { ...wallets, livemode, amount: 1000 });
      const [invoice] = await db
        .insert(invoices)
        .values({
          ...own,
          paymentId: payment.id,
          customerId: customer.id,
          number: "INV-1",
          hostedToken: crypto.randomUUID(),
          subtotalCents: 1000,
          totalCents: 1000,
        })
        .returning();
      const [webhook] = await db
        .insert(webhooks)
        .values({ ...own, url: "https://example.com/hook", secret: "s", events: ["payment.confirmed"] })
        .returning();
      const [request] = await db
        .insert(refundRequests)
        .values({ ...own, paymentId: payment.id, customerId: customer.id, amount: 300 })
        .returning();
      return { product, customer, payment, invoice, webhook, request };
    };
    const test = await fill(false);
    const live = await fill(true);
    paymentId = test.payment.id;
    requestId = test.request.id;
    pages = [
      ["webhook", opener(WebhookPage), test.webhook.id, live.webhook.id],
      ["refund", opener(RefundPage), test.payment.id, live.payment.id],
      ["customer", opener(CustomerPage), test.customer.id, live.customer.id],
      ["invoice", opener(InvoicePage), test.invoice.id, live.invoice.id],
      ["product", opener(EditProductPage), test.product.id, live.product.id],
    ];
  });

  it("open for the team, in its own mode only", async () => {
    signIn({ userId: member, organizationId: teamId });
    for (const [name, open, id, live] of pages) {
      expect(await open(id), name).toBeTruthy();
      await expect(open(live), `${name} of live mode`).rejects.toThrow(/;404/);
    }
  });

  it("stay shut for others", async () => {
    const other = await makeTeam();
    signIn({ userId: await makeMember(other.id, "owner"), organizationId: other.id });
    for (const [name, open, id] of pages) {
      await expect(open(id), `${name} for another team`).rejects.toThrow(/;404/);
    }
    signIn(null);
    for (const [name, open, id] of pages) {
      await expect(open(id), `${name} for a visitor`).rejects.toThrow(/NEXT_REDIRECT/);
    }
  });

  it("tell an open refund page how the payment stands now", async () => {
    const ask = async () => {
      const res = await call(refundState, { params: { id: paymentId } });
      return res.status === 200 ? res.json() : res.status;
    };
    signIn({ userId: owner, organizationId: teamId });
    expect(await ask()).toEqual({ refundedCents: 0, recorded: [], openRequests: [requestId] });
    const txHash = hex(32);
    await db.insert(refunds).values({
      paymentId,
      organizationId: teamId,
      livemode: false,
      amount: 100,
      txHash,
      networkKey: "base-sepolia",
      status: "confirmed",
    });
    expect((await ask()).recorded).toEqual([txHash]);
    const other = await makeTeam();
    signIn({ userId: await makeMember(other.id, "owner"), organizationId: other.id });
    expect(await ask()).toBe(404);
    signIn(null);
    expect(await ask()).toBe(401);
  });

  const refund = async (query: Record<string, string> = {}) =>
    JSON.stringify(await opener(RefundPage, query)(paymentId));

  it("offer a refund to owners and admins, with the amount of the request", async () => {
    signIn({ userId: member, organizationId: teamId });
    expect(await refund()).toContain("Only owners and admins");
    signIn({ userId: owner, organizationId: teamId });
    expect(await refund()).not.toContain("No refund possible");
    expect(await refund({ request: requestId })).toContain('"amount":300');
    await db.update(refundRequests).set({ status: "declined" }).where(eq(refundRequests.id, requestId));
    await expect(refund({ request: requestId })).rejects.toThrow(/;404/);
  });

  it("offer no refund of a payment that cost nothing", async () => {
    signIn({ userId: owner, organizationId: teamId });
    const buyer = await makeCustomer(team);
    const free = await makePayment(team, (await makeProduct(team)).id, buyer.id, { amount: 0 });
    expect(JSON.stringify(await opener(RefundPage)(free.id))).toContain("nothing to refund");
  });
});
