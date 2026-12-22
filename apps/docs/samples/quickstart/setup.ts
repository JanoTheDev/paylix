import { paylix } from "./lib/paylix";

const product = await paylix.createProduct({
  name: "Test product",
  type: "one_time",
  // 5 USDC: a price is a whole number in the token's smallest unit.
  prices: [{ networkKey: "base-sepolia", tokenSymbol: "USDC", amount: "5000000" }],
});
console.log("PAYLIX_PRODUCT_ID =", product.id);

await paylix.testFaucet({ address: process.env.TEST_WALLET! });
