// First: it sets the database address before anything opens a connection.
import { db, makeCustomer, makePayment, makeProduct, makeTeam, TEST_DB, type Team } from "./setup";
import { randomUUID } from "node:crypto";
import { productPrices, refunds, subscriptions } from "@paylix/db/schema";
import { beforeAll, describe, expect, it } from "vitest";
import {
  churn,
  payingCustomers,
  revenueByDay,
  subscriptionsByDay,
  totals,
} from "@/lib/analytics";

const MONTH = 30 * 24 * 60 * 60;
const ago = (days: number) => new Date(Date.now() - days * 24 * 60 * 60 * 1000);
const day = (date: Date) => date.toISOString().slice(0, 10);

describe.skipIf(!TEST_DB)("the merchant's numbers", () => {
  let team: Team;
  let productId: string;

  async function subscribe(values: Partial<typeof subscriptions.$inferInsert> & { who?: string }) {
    const { who, ...rest } = values;
    const customerId = who ?? (await makeCustomer(team)).id;
    await db.insert(subscriptions).values({
      organizationId: team.id,
      livemode: team.livemode,
      productId,
      customerId,
      subscriberAddress: "0x1",
      contractAddress: `0x${randomUUID()}`,
      networkKey: "base-sepolia",
      tokenSymbol: "USDC",
      amount: 10_000_000n,
      intervalSeconds: MONTH,
      onChainId: "1",
      status: "active",
      createdAt: ago(60),
      ...rest,
    });
    return customerId;
  }

  beforeAll(async () => {
    team = await makeTeam();
    productId = (await makeProduct(team, { type: "subscription", billingInterval: "monthly" })).id;
    // Today's list price is not what anybody below signed.
    await db.insert(productPrices).values({
      productId,
      livemode: false,
      networkKey: "base-sepolia",
      tokenSymbol: "USDC",
      amount: 99_000_000n,
    });

    // $10 a month, all along.
    const loyal = await subscribe({});
    // $12 with $2 tax counts as $10, and a week of $7 as $30 a month.
    await subscribe({ amount: 12_000_000n, taxCents: 200 });
    await subscribe({ amount: 7_000_000n, intervalSeconds: MONTH / 30 * 7, status: "past_due" });
    // $50, gone ten days ago. The row was touched today, which is not the cancel date.
    await subscribe({
      amount: 50_000_000n,
      status: "cancelled",
      cancelledAt: ago(10),
      updatedAt: new Date(),
    });
    // From $40 to $20 five days ago: the same customer, half the money.
    const moved = await subscribe({ amount: 40_000_000n, status: "cancelled", cancelledAt: ago(5) });
    await subscribe({ who: moved, amount: 20_000_000n, createdAt: ago(5) });
    // None of these pays.
    await subscribe({ isGift: true, amount: null, onChainId: null, networkKey: "", tokenSymbol: "" });
    await subscribe({ status: "trialing", onChainId: null, trialEndsAt: ago(-3) });
    await subscribe({ status: "cancelled", onChainId: null, trialEndsAt: ago(20), cancelledAt: ago(25) });
    await subscribe({ status: "paused", amount: 5_000_000n, pausedAt: ago(40) });
    // A trial that ended three days ago and pays $15 since.
    await subscribe({ amount: 15_000_000n, trialEndsAt: ago(3) });

    const pay = (days: number, amount: number, values = {}) =>
      makePayment(team, productId, loyal, { amount, createdAt: ago(days), ...values });
    await pay(100, 1000);
    const refunded = await pay(12, 5000, { refundedCents: 2000 });
    await pay(2, 1000);
    await pay(1, 700, { status: "pending" });
    await db.insert(refunds).values({
      paymentId: refunded.id,
      organizationId: team.id,
      livemode: false,
      amount: 2000,
      txHash: `0x${"a".repeat(24)}${randomUUID().replaceAll("-", "")}`,
      networkKey: "base-sepolia",
      status: "confirmed",
      createdAt: ago(4),
    });
    // Another team and the other mode never count.
    const other = await makeTeam();
    await makePayment(other, (await makeProduct(other)).id, (await makeCustomer(other)).id);
    const live = { ...team, livemode: true };
    await makePayment(live, (await makeProduct(live)).id, (await makeCustomer(live)).id);
  });

  const ctx = () => ({ organizationId: team.id, livemode: false });

  it("counts revenue after refunds, each on its own day", async () => {
    const days = await revenueByDay(ctx(), 30);
    expect(days).toHaveLength(30);
    expect(days.at(-1)?.date).toBe(day(new Date()));
    expect(Object.fromEntries(days.filter((d) => d.cents !== 0).map((d) => [d.date, d.cents]))).toEqual({
      [day(ago(12))]: 5000,
      [day(ago(4))]: -2000,
      [day(ago(2))]: 1000,
    });
    expect(await revenueByDay(ctx(), 7)).toHaveLength(7);
    expect(await payingCustomers(ctx(), 30)).toBe(1);
  });

  it("counts MRR as signed, without tax, trials, gifts and pauses", async () => {
    const days = await subscriptionsByDay(ctx(), 30);
    const on = (n: number) => days.find((d) => d.date === day(ago(n)));
    // 10 + 10 + 30 + 50 + 40
    expect(days[0]).toMatchObject({ mrrCents: 14_000, active: 5 });
    expect(on(10)).toMatchObject({ mrrCents: 9000, active: 4 });
    expect(on(5)).toMatchObject({ mrrCents: 7000, active: 4 });
    expect(days.at(-1)).toMatchObject({ mrrCents: 8500, active: 5 });
  });

  it("does not call a change of plan a lost customer", async () => {
    const result = await churn(ctx(), 30);
    // Five paid at the start, one left; $50 and half of $40 of $140 are gone.
    expect(result.customers).toBeCloseTo(1 / 5);
    expect(result.revenue).toBeCloseTo(70 / 140);
    expect(await churn({ organizationId: "nobody", livemode: false }, 30)).toEqual({
      customers: null,
      revenue: null,
    });
  });

  it("falls back to the price for rows without a signed amount", async () => {
    const own = await makeTeam();
    const saved = team;
    team = own;
    await subscribe({ amount: null, quantity: 2 });
    team = saved;
    const days = await subscriptionsByDay({ organizationId: own.id, livemode: false }, 7);
    expect(days.at(-1)?.mrrCents).toBe(19_800);
  });

  it("sums up everything", async () => {
    expect(await totals(ctx())).toEqual({
      revenueCents: 5000,
      payments: 4,
      active: 4,
      gifts: 1,
      trialing: 1,
      convertingSoon: 1,
      pastDue: 1,
      paused: 1,
      trialConversion: 0.5,
    });
  });
});
