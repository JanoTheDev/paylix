import { describe, expect, it } from "vitest";
import { priceSession, type SessionPriceInput } from "../session-price";

const USDC = 10_000n; // base units per cent, 6 decimals
const DAI = 10n ** 16n; // 18 decimals

function input(overrides: Partial<SessionPriceInput> = {}): SessionPriceInput {
  return {
    subtotal: 100_000_000n, // $100
    unitsPerCent: USDC,
    coupon: null,
    tax: { rateBps: null, label: null, reverseChargeEligible: false, merchantCountry: null },
    buyer: { country: null, taxId: null },
    ...overrides,
  };
}
const percent = (percentOff: number) => ({
  type: "percent" as const,
  percentOff,
  amountOffCents: null,
});
const fixed = (amountOffCents: number) => ({
  type: "fixed" as const,
  percentOff: null,
  amountOffCents,
});
const vat = { rateBps: 2000, label: "VAT", reverseChargeEligible: true, merchantCountry: "NL" };

describe("priceSession", () => {
  it("is the plain price without coupon and tax", () => {
    expect(priceSession(input())).toEqual({
      subtotalAmount: 100_000_000n,
      discountAmount: null,
      discountCents: null,
      taxAmount: null,
      taxRateBps: null,
      taxLabel: null,
      amount: 100_000_000n,
    });
  });

  it("taxes what is left after the coupon: 100, 10% off, 20% tax is 108", () => {
    const price = priceSession(input({ coupon: percent(10), tax: vat }));
    expect(price.amount).toBe(108_000_000n);
    expect(price.taxAmount).toBe(18_000_000n);
    expect(price.discountAmount).toBe(10_000_000n);
    expect(price.subtotalAmount - (price.discountAmount ?? 0n) + (price.taxAmount ?? 0n)).toBe(price.amount);
  });

  it("reports the discount in real cents", () => {
    expect(priceSession(input({ subtotal: 20_000_000n, coupon: percent(10) })).discountCents).toBe(200);
  });

  it.each([10n, 1_000n, 1_000_000n])("is exact for %s tokens with 18 decimals", (whole) => {
    const subtotal = whole * 10n ** 18n;
    const price = priceSession(input({ subtotal, unitsPerCent: DAI, coupon: percent(10) }));
    expect(price.discountAmount).toBe(subtotal / 10n);
    expect(price.amount).toBe((subtotal * 9n) / 10n);
  });

  it("keeps huge cent figures inside the column", () => {
    const subtotal = 10n ** 30n;
    expect(
      priceSession(input({ subtotal, unitsPerCent: DAI, coupon: percent(50) })).discountCents,
    ).toBe(2_147_483_647);
  });

  it("converts a fixed coupon by the token's decimals and never goes below zero", () => {
    expect(
      priceSession(input({ subtotal: 10n ** 19n, unitsPerCent: DAI, coupon: fixed(250) })).amount,
    ).toBe(75n * 10n ** 17n);
    expect(priceSession(input({ coupon: fixed(999_999) })).amount).toBe(0n);
  });

  it.each([
    ["a valid number from another country", "DE", "DE 123.456.789", 0n],
    ["any other text", "DE", "x", 20_000_000n],
    ["a number of another country", "FR", "DE123456789", 20_000_000n],
    ["no country", null, "DE123456789", 20_000_000n],
    ["the merchant's own country", "NL", "NL123456789B01", 20_000_000n],
    ["a country outside the EU", "US", "US123456789", 20_000_000n],
  ])("reverse charge with %s", (_name, country, taxId, tax) => {
    const price = priceSession(input({ tax: vat, buyer: { country, taxId } }));
    expect(price.taxAmount).toBe(tax);
    expect(price.amount).toBe(100_000_000n + tax);
  });

  it("never drops tax for a product that has no reverse charge", () => {
    const price = priceSession(
      input({
        tax: { ...vat, reverseChargeEligible: false },
        buyer: { country: "DE", taxId: "DE123456789" },
      }),
    );
    expect(price.taxAmount).toBe(20_000_000n);
  });
});
