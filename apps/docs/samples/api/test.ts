import { paylix } from "../client";

// #region testFaucet
const { txHash, amountMinted } = await paylix.testFaucet({
  address: "0x1111111111111111111111111111111111111111",
  amount: 100, // whole test USDC
});
// #endregion

export { amountMinted, txHash };
