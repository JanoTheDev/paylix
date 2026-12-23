import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { CompletedCard, ExpiredCard } from "./end-states";
import { OrderSummary } from "./order-summary";
import type { Checkout } from "./types";

const usdc = {
  symbol: "USDC",
  name: "USD Coin",
  decimals: 6,
  address: "0x00000000000000000000000000000000000000c3",
  scheme: "eip2612",
  eip712Version: "2",
} as const;

function checkout(change: Partial<Checkout> = {}, state: Partial<Checkout["state"]> = {}) {
  return {
    id: "c1",
    type: "one_time",
    livemode: true,
    quantity: 1,
    token: usdc,
    coupon: null,
    product: {
      name: "Coffee",
      description: null,
      billingInterval: "monthly",
      trialSeconds: 0,
      trialLabel: "14 days",
    },
    prices: [],
    successUrl: null,
    cancelUrl: null,
    subscription: null,
    change: null,
    ...change,
    state: {
      status: "viewed",
      amount: "10000000",
      subtotalAmount: "10000000",
      discountAmount: null,
      taxAmount: null,
      ...state,
    },
  } as unknown as Checkout;
}

const text = (node: React.ReactElement) =>
  renderToStaticMarkup(node)
    .replace(/<[^>]+>/g, " ")
    .replace(/\s+/g, " ");
const summary = (c: Checkout, trialOffered = false) =>
  text(<OrderSummary checkout={c} trialOffered={trialOffered} />);
const completed = (c: Checkout) =>
  text(<CompletedCard checkout={c} portalUrl={null} redirecting={false} />);

describe("the order on the checkout page", () => {
  it("shows price, discount, tax and total", () => {
    const shown = summary(
      checkout({}, { amount: "10800000", discountAmount: "1000000", taxAmount: "1800000", taxLabel: "VAT 20%" }),
    );
    expect(shown).toMatch(
      /Price 10\.00 USDC Discount -1\.00 USDC VAT 20% 1\.80 USDC Total 10\.80 USDC/,
    );
  });

  it("puts no dollar sign on coins", () => {
    const weth = { ...usdc, symbol: "WETH", decimals: 18 };
    const shown = summary(checkout({ token: weth }, { amount: "3000000000000000" }));
    expect(shown).toContain("0.003 WETH");
    expect(shown).not.toContain("$");
  });

  it("says how many days a month has, and what a trial costs later", () => {
    const plan = checkout({ type: "subscription" });
    expect(summary(plan)).toContain("10.00 USDC every 30 days, until you cancel");
    expect(summary(plan, true)).toContain("Free for 14 days, then 10.00 USDC every 30 days");
  });

  it("says what follows when a coupon ends", () => {
    const plan = checkout(
      { type: "subscription", coupon: { duration: "repeating", durationInCycles: 3 } },
      { amount: "8000000", discountAmount: "2000000" },
    );
    expect(summary(plan)).toContain(
      "8.00 USDC for each of the first 3 payments, then 10.00 USDC every 30 days",
    );
  });

  it("marks test orders", () => {
    expect(summary(checkout({ livemode: false }))).toContain("Test mode");
    expect(completed(checkout({ livemode: false }))).toContain("Test mode");
    expect(summary(checkout())).not.toContain("Test mode");
  });

  it("speaks of a trial only when one was started", () => {
    const plan = checkout({ type: "subscription" });
    expect(
      completed({ ...plan, subscription: { status: "active", trialEndsAt: null } }),
    ).toContain("Your subscription is active");
    expect(completed({ ...plan, subscription: { status: "trialing", trialEndsAt: "2027-01-15T10:00:00Z" } })).toMatch(
      /Nothing was charged\. The first payment of 10\.00 USDC is taken on Jan 15, 2027, 10:00 UTC/,
    );
  });

  it("does not say how a subscription is doing to somebody without the key", () => {
    const shown = completed(checkout({ type: "subscription", subscription: null }));
    expect(shown).toContain("This checkout is completed.");
    expect(shown).not.toMatch(/is active|has arrived/);
  });

  it.each([
    ["cancelled", "This subscription has ended"],
    ["expired", "This subscription has ended"],
    ["trial_conversion_failed", "A payment is missing"],
    ["past_due", "A payment is missing"],
    ["paused", "Your subscription is paused"],
  ] as const)("does not call a subscription that is %s active or paid", (status, title) => {
    const shown = completed(
      checkout({
        type: "subscription",
        subscription: { status, trialEndsAt: "2027-01-15T10:00:00Z" },
      }),
    );
    expect(shown).toContain(title);
    expect(shown).not.toMatch(/is active|has arrived|has started/);
  });

  it("offers a way on when the checkout has expired", () => {
    const html = renderToStaticMarkup(
      <ExpiredCard checkout={checkout({ cancelUrl: "https://shop.example/cart" })} />,
    );
    expect(html).toContain('href="/checkout/restart/c1"');
    expect(html).toContain('href="https://shop.example/cart"');
  });

  it.each([
    ["paid", "This bill is already paid"],
    ["void", "This bill was withdrawn"],
  ] as const)("offers nothing to pay on a bill that is %s", (bill, title) => {
    const html = renderToStaticMarkup(<ExpiredCard checkout={checkout({ bill })} />);
    expect(html).toContain(title);
    expect(html).toContain("There is nothing to pay.");
    expect(html).not.toContain("/checkout/restart/");
  });
});
