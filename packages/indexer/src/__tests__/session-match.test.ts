import { getToken, resolveTokenAddress } from "@paylix/config/networks";
import { describe, expect, it } from "vitest";
import { type Expected, mismatch, type Paid } from "../session-match";

const USDC = resolveTokenAddress(getToken("base", "USDC"));
const merchant = `0x${"Ab".repeat(20)}`;
const expected: Expected = {
  livemode: true,
  networkKey: "base",
  tokenSymbol: "USDC",
  merchant,
  amount: 500_000_000n,
  interval: null,
};
const paid: Paid = {
  livemode: true,
  networkKey: "base",
  token: USDC,
  merchant: merchant.toLowerCase(),
  amount: 500_000_000n,
  interval: null,
};

describe("mismatch", () => {
  it("accepts the exact payment, whatever the letter case", () => {
    expect(mismatch(expected, paid)).toBeNull();
    expect(mismatch(expected, { ...paid, token: USDC.toLowerCase() })).toBeNull();
  });

  it.each<[string, Partial<Paid>]>([
    ["one unit instead of the price", { amount: 1n }],
    ["more than the price", { amount: 500_000_001n }],
    ["another token", { token: `0x${"99".repeat(20)}` }],
    ["another network", { networkKey: "polygon" }],
    ["another merchant", { merchant: `0x${"77".repeat(20)}` }],
    ["test money", { livemode: false }],
    ["a subscription", { interval: 60n }],
  ])("refuses %s", (_name, change) => {
    expect(mismatch(expected, { ...paid, ...change })).toEqual(expect.any(String));
  });

  it("refuses another interval, and a one-time payment for a subscription", () => {
    const monthly = { ...expected, interval: 2_592_000n };
    expect(mismatch(monthly, { ...paid, interval: 2_592_000n })).toBeNull();
    expect(mismatch(monthly, { ...paid, interval: 60n })).toContain("60 seconds");
    expect(mismatch(monthly, paid)).toContain("one-time");
  });

  it("refuses an order that has no currency", () => {
    expect(mismatch({ ...expected, tokenSymbol: null }, paid)).toContain("no currency");
  });
});
