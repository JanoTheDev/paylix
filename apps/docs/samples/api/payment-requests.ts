import { paylix } from "../client";

const requestId = "7f1c0f6e-4f0a-4c53-9d61-0a4e5f0c1a09";

// #region createPaymentRequest
const request = await paylix.createPaymentRequest({
  recipientName: "Ada Lovelace",
  recipientEmail: "ada@example.com",
  lines: [{ description: "Design work", quantity: 2, unitAmount: "150000000" }], // 2 x 150 USDC
  networkKey: "base",
  tokenSymbol: "USDC",
  dueAt: "2027-01-31T00:00:00.000Z",
  sendEmail: true,
});
console.log(request.url); // only in this answer
// #endregion

// #region getPaymentRequest
const { status, paymentId } = await paylix.getPaymentRequest(requestId);
// #endregion

// #region listPaymentRequests
const { paymentRequests } = await paylix.listPaymentRequests({ status: "open" });
// #endregion

// #region voidPaymentRequest
await paylix.voidPaymentRequest(requestId);
// #endregion

export { paymentId, paymentRequests, status };
