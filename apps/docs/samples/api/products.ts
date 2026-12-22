import { paylix } from "../client";

const productId = "7f1c0f6e-4f0a-4c53-9d61-0a4e5f0c1a03";

// #region createProduct
const product = await paylix.createProduct({
  name: "Pro plan",
  type: "subscription",
  billingInterval: "monthly",
  // 10 USDC. USDC has 6 decimals on Base.
  prices: [{ networkKey: "base", tokenSymbol: "USDC", amount: "10000000" }],
  trialDays: 14,
});
// #endregion

// #region getProduct
const { prices } = await paylix.getProduct(productId);
// #endregion

// #region listProducts
const products = await paylix.listProducts();
// #endregion

// #region updateProduct
await paylix.updateProduct(productId, { name: "Pro plan 2027", trialDays: 7 });
// #endregion

export { prices, product, products };
