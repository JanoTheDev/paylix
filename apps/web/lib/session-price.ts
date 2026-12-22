import { isEuVatId } from "./tax-rates";

export interface PriceCoupon {
  type: "percent" | "fixed";
  percentOff: number | null;
  amountOffCents: number | null;
}

export interface SessionPriceInput {
  /** Unit price times quantity, in the token's base units. */
  subtotal: bigint;
  /** Base units in one cent of this token. */
  unitsPerCent: bigint;
  coupon: PriceCoupon | null;
  tax: {
    rateBps: number | null;
    label: string | null;
    reverseChargeEligible: boolean;
    merchantCountry: string | null;
  };
  buyer: { country: string | null; taxId: string | null };
}

export interface SessionPrice {
  subtotalAmount: bigint;
  discountAmount: bigint | null;
  discountCents: number | null;
  taxAmount: bigint | null;
  taxRateBps: number | null;
  taxLabel: string | null;
  amount: bigint;
}

/** The discount_cents column is a 32-bit integer. */
const MAX_CENTS = 2_147_483_647n;

function discountOf(
  coupon: PriceCoupon,
  subtotal: bigint,
  unitsPerCent: bigint,
): bigint {
  const off =
    coupon.type === "percent"
      ? (subtotal * BigInt(coupon.percentOff ?? 0)) / 100n
      : BigInt(coupon.amountOffCents ?? 0) * unitsPerCent;
  return off > subtotal ? subtotal : off;
}

/**
 * The one rule for what a checkout costs: subtotal, minus coupon, plus tax on
 * what is left. It always starts from the subtotal, so the order in which
 * coupon, country and currency change makes no difference.
 */
export function priceSession(input: SessionPriceInput): SessionPrice {
  const { subtotal, unitsPerCent, coupon, tax, buyer } = input;
  const discount = coupon ? discountOf(coupon, subtotal, unitsPerCent) : null;
  const taxable = subtotal - (discount ?? 0n);

  const rateBps = tax.rateBps ?? 0;
  const merchantCountry = tax.merchantCountry?.trim().toUpperCase();
  const reverseCharge =
    tax.reverseChargeEligible &&
    // Unknown could be the buyer's own country, where the tax is due.
    !!merchantCountry &&
    buyer.country !== null &&
    buyer.country !== merchantCountry &&
    isEuVatId(buyer.country, buyer.taxId);
  const taxed = rateBps > 0 && !reverseCharge;
  const taxAmount = taxed ? (taxable * BigInt(rateBps)) / 10_000n : 0n;

  const cents = discount === null ? null : discount / unitsPerCent;
  return {
    subtotalAmount: subtotal,
    discountAmount: discount,
    discountCents:
      cents === null ? null : Number(cents > MAX_CENTS ? MAX_CENTS : cents),
    taxAmount: rateBps > 0 ? taxAmount : null,
    taxRateBps: taxed ? rateBps : null,
    taxLabel: taxed
      ? (tax.label ?? `Tax ${(rateBps / 100).toFixed(2)}%`)
      : rateBps > 0
        ? "Reverse charge"
        : null,
    amount: taxable + taxAmount,
  };
}
