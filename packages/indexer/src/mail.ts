// Loads every kind of mail, so that no row meets a sender that cannot render it.
import "./abandonment";
import "./emails/customer-emails";
import "./operator-alert";
import { collectMerchantNotices } from "./emails/merchant-emails";
import { startSender } from "./emails/outbox";
import { collectPaymentRequestReminders } from "./emails/payment-requests";
import { collectRenewalReminders } from "./emails/renewals";
import { collectInvoices } from "./invoices/send-email";

export { stopSender as stopEmailSender } from "./emails/outbox";

export async function collectEmails(): Promise<void> {
  for (const collect of [
    collectInvoices,
    collectMerchantNotices,
    collectRenewalReminders,
    collectPaymentRequestReminders,
  ]) {
    await collect().catch((err) => console.error("[Mail] Looking for news failed:", err));
  }
}

export const startEmailSender = () => startSender(collectEmails);
