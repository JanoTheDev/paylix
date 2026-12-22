// #region client
import { Paylix } from "@paylix/sdk";

export const paylix = new Paylix({
  apiKey: process.env.PAYLIX_SECRET_KEY!, // sk_test_... or sk_live_..., only on your server
  backendUrl: process.env.PAYLIX_URL!, // the address of your Paylix
});
// #endregion
