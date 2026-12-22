import { paylix } from "../client";

const checkoutId = "7f1c0f6e-4f0a-4c53-9d61-0a4e5f0c1a02";

// #region createCheckout
const checkout = await paylix.createCheckout({
  productId: "7f1c0f6e-4f0a-4c53-9d61-0a4e5f0c1a03",
  customerId: "user_123",
  successUrl: "https://shop.example.com/thanks",
  cancelUrl: "https://shop.example.com/cart",
  metadata: { orderId: "order_42" },
});
// Send the buyer to checkout.checkoutUrl
// #endregion

// #region getCheckout
const { status, paymentId } = await paylix.getCheckout(checkoutId);
if (status === "completed") console.log("Paid:", paymentId);
// #endregion

// #region applyCouponToCheckout
const coupon = await paylix.applyCouponToCheckout(checkoutId, "WELCOME10");
console.log(coupon.discountCents, coupon.amount);
// #endregion

// #region removeCouponFromCheckout
await paylix.removeCouponFromCheckout(checkoutId);
// #endregion

export { checkout };
