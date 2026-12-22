import type { CheckoutSession, Subscription } from "@paylix/db/schema";
import { expect, it, vi } from "vitest";

vi.hoisted(() => {
  process.env.NEXT_PUBLIC_NETWORK = "base-sepolia";
});
const { withoutKeptCoupon } = await import("@/lib/subscription-change");

it("counts the coupon of a change unless it goes on for the same plan", () => {
  const old = { appliedCouponId: "coupon", productId: "small" } as Subscription;
  const couponCounted = (checkout: Partial<CheckoutSession>) =>
    withoutKeptCoupon(checkout as CheckoutSession, { old, startsAt: null }).appliedCouponId;

  expect(couponCounted({ appliedCouponId: "coupon", productId: "small" })).toBeNull();
  expect(couponCounted({ appliedCouponId: "coupon", productId: "big" })).toBe("coupon");
  expect(couponCounted({ appliedCouponId: "other", productId: "small" })).toBe("other");
});
