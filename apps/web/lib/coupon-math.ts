export type CouponType = "percent" | "fixed";
export type CouponDuration = "once" | "forever" | "repeating";

export interface CouponForMath {
  type: CouponType;
  percentOff: number | null;
  amountOffCents: number | null;
  duration: CouponDuration;
  durationInCycles: number | null;
  maxRedemptions: number | null;
  redemptionCount: number;
  redeemBy: Date | null;
  isActive: boolean;
}

export type CouponValidation =
  | { ok: true }
  | {
      ok: false;
      reason:
        | "not_active"
        | "expired"
        | "exhausted"
        | "invalid_percent"
        | "invalid_amount";
    };

/**
 * Normalizes a merchant-entered code. Uppercase trim — we store the same
 * canonical form, so a case-insensitive unique constraint falls out of the
 * (org, code) unique index in the schema.
 */
export function canonicalCouponCode(input: string): string {
  return input.trim().toUpperCase();
}

export function validateCoupon(
  coupon: CouponForMath,
  now: Date,
): CouponValidation {
  if (!coupon.isActive) return { ok: false, reason: "not_active" };
  if (coupon.redeemBy && coupon.redeemBy.getTime() <= now.getTime()) {
    return { ok: false, reason: "expired" };
  }
  if (
    coupon.maxRedemptions !== null &&
    coupon.redemptionCount >= coupon.maxRedemptions
  ) {
    return { ok: false, reason: "exhausted" };
  }
  if (coupon.type === "percent") {
    if (
      coupon.percentOff === null ||
      coupon.percentOff <= 0 ||
      coupon.percentOff > 100
    ) {
      return { ok: false, reason: "invalid_percent" };
    }
  } else {
    if (coupon.amountOffCents === null || coupon.amountOffCents <= 0) {
      return { ok: false, reason: "invalid_amount" };
    }
  }
  return { ok: true };
}
