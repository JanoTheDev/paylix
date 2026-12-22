import { paylix } from "../client";

const paymentId = "7f1c0f6e-4f0a-4c53-9d61-0a4e5f0c1a01";

// #region verifyPayment
const payment = await paylix.verifyPayment({ paymentId });
if (payment.verified) {
  console.log(`Paid ${payment.amount / 100} ${payment.token}`);
}
// #endregion

// #region getPayment
const same = await paylix.getPayment(paymentId);
// #endregion

// #region listPayments
const payments = await paylix.listPayments({
  customerId: "user_123",
  status: "confirmed",
  metadata: { orderId: "order_42" },
});
// #endregion

// #region refundPayment
const refund = await paylix.refundPayment({
  paymentId,
  amount: 500, // cents
  txHash: `0x${"ab".repeat(32)}`, // the transfer you sent to the buyer
  reason: "requested_by_customer",
});
// #endregion

// #region listRefunds
const { refunds } = await paylix.listRefunds({ limit: 50 });
// #endregion

// #region listRefundRequests
const waiting = await paylix.listRefundRequests({ status: "pending" });
// #endregion

// #region listInvoices
const { invoices } = await paylix.listInvoices({
  createdAfter: "2026-01-01T00:00:00.000Z",
  createdBefore: "2026-02-01T00:00:00.000Z",
});
// #endregion

export { invoices, payments, refund, refunds, same, waiting };
