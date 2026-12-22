import {
  checkoutSessions,
  customerNotificationPreferences,
  customers,
  customerWallets,
  emailOutbox,
  invoiceLineItems,
  invoices,
  paymentRequests,
  payments,
  refundRequests,
  refunds,
  subscriptions,
} from "@paylix/db/schema";
import { and, eq, getTableColumns, inArray, or, type SQL, sql } from "drizzle-orm";
import { db } from "./db";
import { orgScope } from "./org-scope";

type Customer = typeof customers.$inferSelect;
type Reader = Pick<typeof db, "select">;

/** Can still charge the customer, or start to. */
const LIVE_STATUSES = ["active", "past_due", "paused", "trialing"] as const;

export function liveSubscriptions(reader: Reader, customerId: string) {
  return reader
    .select({ id: subscriptions.id, status: subscriptions.status })
    .from(subscriptions)
    .where(
      and(
        eq(subscriptions.customerId, customerId),
        inArray(subscriptions.status, [...LIVE_STATUSES]),
      ),
    );
}

/** Checkouts of this customer: by the merchant's id, and by what came out of them. */
function sessionsOf(reader: Reader, customer: Customer): SQL {
  return and(
    orgScope(checkoutSessions, customer),
    or(
      eq(checkoutSessions.customerId, customer.customerId),
      inArray(
        checkoutSessions.paymentId,
        reader
          .select({ id: payments.id })
          .from(payments)
          .where(eq(payments.customerId, customer.id)),
      ),
      inArray(
        checkoutSessions.subscriptionId,
        reader
          .select({ id: subscriptions.id })
          .from(subscriptions)
          .where(eq(subscriptions.customerId, customer.id)),
      ),
    ),
  ) as SQL;
}

/** Everything stored about one customer, as plain JSON to hand over. */
export async function exportCustomer(customer: Customer) {
  // Our own working data, not the customer's: signatures, keys and errors.
  const {
    pendingPermitSignature: _signature,
    lastChargeError: _chargeError,
    trialConversionLastError: _trialError,
    ...subscriptionColumns
  } = getTableColumns(subscriptions);
  const { tokenHash: _token, createdBy: _by, ...requestColumns } = getTableColumns(paymentRequests);
  const { createdBy: _refundedBy, ...refundColumns } = getTableColumns(refunds);
  const { decidedBy: _decidedBy, ...refundRequestColumns } = getTableColumns(refundRequests);
  const { hostedToken: _hosted, emailError: _mailError, ...invoiceColumns } = getTableColumns(invoices);

  const [
    wallets,
    notificationPreferences,
    checkouts,
    customerPayments,
    customerRefunds,
    customerRefundRequests,
    customerSubscriptions,
    customerInvoices,
    lineItems,
    customerPaymentRequests,
  ] = await Promise.all([
    db.select().from(customerWallets).where(eq(customerWallets.customerId, customer.id)),
    db
      .select()
      .from(customerNotificationPreferences)
      .where(eq(customerNotificationPreferences.customerId, customer.id)),
    db
      .select({
        id: checkoutSessions.id,
        status: checkoutSessions.status,
        amount: checkoutSessions.amount,
        networkKey: checkoutSessions.networkKey,
        tokenSymbol: checkoutSessions.tokenSymbol,
        buyerCountry: checkoutSessions.buyerCountry,
        buyerTaxId: checkoutSessions.buyerTaxId,
        buyerFirstName: checkoutSessions.buyerFirstName,
        buyerLastName: checkoutSessions.buyerLastName,
        buyerEmail: checkoutSessions.buyerEmail,
        buyerPhone: checkoutSessions.buyerPhone,
        metadata: checkoutSessions.metadata,
        createdAt: checkoutSessions.createdAt,
      })
      .from(checkoutSessions)
      .where(sessionsOf(db, customer)),
    db.select().from(payments).where(eq(payments.customerId, customer.id)),
    db
      .select(refundColumns)
      .from(refunds)
      .innerJoin(payments, eq(payments.id, refunds.paymentId))
      .where(eq(payments.customerId, customer.id)),
    db
      .select(refundRequestColumns)
      .from(refundRequests)
      .where(eq(refundRequests.customerId, customer.id)),
    db
      .select(subscriptionColumns)
      .from(subscriptions)
      .where(eq(subscriptions.customerId, customer.id)),
    db.select(invoiceColumns).from(invoices).where(eq(invoices.customerId, customer.id)),
    db
      .select(getTableColumns(invoiceLineItems))
      .from(invoiceLineItems)
      .innerJoin(invoices, eq(invoices.id, invoiceLineItems.invoiceId))
      .where(eq(invoices.customerId, customer.id)),
    db
      .select(requestColumns)
      .from(paymentRequests)
      .where(eq(paymentRequests.customerId, customer.id)),
  ]);

  return {
    exportedAt: new Date(),
    customer,
    wallets,
    notificationPreferences,
    checkouts,
    payments: customerPayments,
    refunds: customerRefunds,
    refundRequests: customerRefundRequests,
    subscriptions: customerSubscriptions,
    invoices: customerInvoices.map((invoice) => ({
      ...invoice,
      lineItems: lineItems.filter((item) => item.invoiceId === invoice.id),
    })),
    paymentRequests: customerPaymentRequests,
  };
}

/**
 * Removes a customer's personal data for good and hides the customer.
 *
 * Kept, because the merchant must be able to show their books: invoices as
 * issued, payments, refunds and ended subscriptions with their public wallet
 * addresses and the metadata the merchant put on them.
 *
 * Refused while a subscription can still charge: answers those and changes
 * nothing.
 */
export async function eraseCustomer(customer: Customer) {
  return db.transaction(async (tx) => {
    await tx
      .select({ id: customers.id })
      .from(customers)
      .where(eq(customers.id, customer.id))
      .for("update");
    const live = await liveSubscriptions(tx, customer.id);
    if (live.length > 0) return live;

    const erasedId = `erased_${customer.id}`;
    // Before the customer: finding the checkouts needs the old id.
    await tx
      .update(checkoutSessions)
      .set({
        customerId: erasedId,
        buyerCountry: null,
        buyerTaxId: null,
        buyerFirstName: null,
        buyerLastName: null,
        buyerEmail: null,
        buyerPhone: null,
      })
      .where(sessionsOf(tx, customer));
    await tx
      .update(customers)
      .set({
        // A new id, so somebody who comes back starts as a new customer.
        customerId: erasedId,
        email: null,
        firstName: null,
        lastName: null,
        phone: null,
        walletAddress: null,
        country: null,
        taxId: null,
        metadata: {},
        deletedAt: customer.deletedAt ?? new Date(),
      })
      .where(eq(customers.id, customer.id));
    if (customer.email) {
      // The row stays, so the same mail is not queued again.
      await tx
        .update(emailOutbox)
        .set({ recipient: null, data: {}, lastError: null, nextAttemptAt: null })
        .where(
          and(
            eq(emailOutbox.organizationId, customer.organizationId),
            sql`lower(${emailOutbox.recipient}) = ${customer.email.toLowerCase()}`,
          ),
        );
    }
    await tx.delete(customerWallets).where(eq(customerWallets.customerId, customer.id));
    await tx
      .delete(customerNotificationPreferences)
      .where(eq(customerNotificationPreferences.customerId, customer.id));
    await tx
      .update(refundRequests)
      .set({ reason: null })
      .where(eq(refundRequests.customerId, customer.id));
    await tx
      .update(paymentRequests)
      .set({ recipientName: null, recipientEmail: null })
      .where(eq(paymentRequests.customerId, customer.id));
    await tx
      .update(subscriptions)
      .set({ pendingPermitSignature: null })
      .where(eq(subscriptions.customerId, customer.id));
    return [];
  });
}
