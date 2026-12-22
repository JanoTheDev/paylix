import { paylix } from "../client";

// #region createCoupon
const coupon = await paylix.createCoupon({
  code: "WELCOME10",
  type: "percent",
  percentOff: 10,
  duration: "once",
  maxRedemptions: 500,
});
// #endregion

// #region listCoupons
const coupons = await paylix.listCoupons();
// #endregion

// #region archiveCoupon
await paylix.archiveCoupon(coupon.id);
// #endregion

export { coupons };
