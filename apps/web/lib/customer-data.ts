import {
  checkoutSessions,
  customerNotificationPreferences,
  customers,
  customerWallets,
  emailOutbox,
  idempotencyKeys,
  invoiceLineItems,
  invoices,
  paymentRequests,
  payments,
  refundRequests,
  refunds,
  subscriptions,
  webhookDeliveries,
  webhooks,
} from "@paylix/db/schema";
import { and, eq, getTableColumns, gte, inArray, like, or, type SQL, sql } from "drizzle-orm";
import {
  isOpen,
  isRelayInFlight,
  OPEN_STATUSES,
} from "@/app/api/checkout/[id]/edit-session";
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
      inArray(
        checkoutSessions.paymentRequestId,
        reader
          .select({ id: paymentRequests.id })
          .from(paymentRequests)
          .where(eq(paymentRequests.customerId, customer.id)),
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

  const itemsOf = new Map<string, typeof lineItems>();
  for (const item of lineItems) {
    const items = itemsOf.get(item.invoiceId);
    if (items) items.push(item);
    else itemsOf.set(item.invoiceId, [item]);
  }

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
      lineItems: itemsOf.get(invoice.id) ?? [],
    })),
    paymentRequests: customerPaymentRequests,
  };
}

/**
 * Removes a customer's personal data for good and hides the customer.
 *
 * Kept, because the merchant must be able to show their books: invoices as
 * issued, payments, refunds and ended subscriptions with their public wallet
 * addresses and the metadata the merchant put on them. Also kept: the merchant's
 * own id for the customer in webhook events already made, the merchant's answer
 * to a refund request, and the merchant's blocklist.
 *
 * Changes nothing and says why while a payment is being sent (`paying`) or a
 * subscription can still charge (`live`).
 */
export async function eraseCustomer({ id }: Customer): Promise<{
  paying: boolean;
  live: Awaited<ReturnType<typeof liveSubscriptions>>;
}> {
  return db.transaction(async (tx) => {
    const byId = eq(customers.id, id);
    const [found] = await tx.select().from(customers).where(byId);
    // Checkouts first and then the customer, in the order a payment takes them.
    // Held to the end, so no payment can start on one of them.
    const sessions = await tx
      .select()
      .from(checkoutSessions)
      .where(sessionsOf(tx, found))
      .orderBy(checkoutSessions.id)
      .for("update");
    const paying = sessions.some(
      (session) =>
        session.status === "relaying" || (isOpen(session.status) && isRelayInFlight(session)),
    );
    // Before the customer is locked: a starting trial holds that lock and waits
    // for its checkout, which is locked here.
    if (paying) return { paying, live: [] };

    const [customer] = await tx.select().from(customers).where(byId).for("update");
    const live = await liveSubscriptions(tx, id);
    if (live.length > 0) return { paying, live };

    const sessionIds = sessions.map((session) => session.id);
    if (sessionIds.length > 0) {
      const which = inArray(checkoutSessions.id, sessionIds);
      await tx
        .update(checkoutSessions)
        .set({ status: "expired" })
        .where(and(which, inArray(checkoutSessions.status, [...OPEN_STATUSES])));
      await tx
        .update(checkoutSessions)
        .set({
          // Should a payment still arrive, it belongs to a new customer.
          customerId: null,
          buyerCountry: null,
          buyerTaxId: null,
          buyerFirstName: null,
          buyerLastName: null,
          buyerEmail: null,
          buyerPhone: null,
        })
        .where(which);
      // The only mail that holds the customer's address; the others look it up
      // when they are sent. The row stays, so it is not queued again.
      await tx
        .update(emailOutbox)
        .set({ recipient: null, lastError: null, nextAttemptAt: null })
        .where(
          inArray(
            emailOutbox.dedupeKey,
            sessionIds.map((sessionId) => `checkout-recovery:${sessionId}`),
          ),
        );
    }
    await tx
      .update(customers)
      .set({
        // A new id, so somebody who comes back starts as a new customer.
        customerId: `erased_${id}`,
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
      .where(byId);
    await tx.delete(customerWallets).where(eq(customerWallets.customerId, id));
    await tx
      .delete(customerNotificationPreferences)
      .where(eq(customerNotificationPreferences.customerId, id));
    await tx
      .update(paymentRequests)
      .set({ recipientName: null, recipientEmail: null, note: null })
      .where(eq(paymentRequests.customerId, id));
    // Nobody is left to pay an open one, and paying would write a new customer.
    await tx
      .update(paymentRequests)
      .set({ status: "void", voidedAt: new Date() })
      .where(and(eq(paymentRequests.customerId, id), eq(paymentRequests.status, "open")));
    await tx
      .update(subscriptions)
      .set({ pendingPermitSignature: null })
      .where(eq(subscriptions.customerId, id));

    // The customer's own words, and every copy of them.
    const theirPayments = sql`(select ${payments.id}::text from ${payments} where ${payments.customerId} = ${id})`;
    await tx.update(refundRequests).set({ reason: null }).where(eq(refundRequests.customerId, id));
    await tx
      .update(refunds)
      .set({ reason: null })
      .where(sql`${refunds.paymentId}::text in ${theirPayments}`);
    await tx
      .update(webhookDeliveries)
      .set({ payload: sql`jsonb_set(${webhookDeliveries.payload}, '{data,reason}', 'null')` })
      .where(
        and(
          inArray(
            webhookDeliveries.webhookId,
            tx
              .select({ id: webhooks.id })
              .from(webhooks)
              .where(eq(webhooks.organizationId, customer.organizationId)),
          ),
          gte(webhookDeliveries.createdAt, customer.createdAt),
          sql`${webhookDeliveries.payload} #>> '{data,reason}' is not null`,
          sql`${webhookDeliveries.payload} #>> '{data,paymentId}' in ${theirPayments}`,
        ),
      );
    // Notices to the team name the customer. They still go out, without the name.
    await tx
      .update(emailOutbox)
      .set({ data: { line: "Something about a customer whose data was erased since" } })
      .where(
        and(
          eq(emailOutbox.organizationId, customer.organizationId),
          like(emailOutbox.kind, "merchant-%"),
          sql`split_part(${emailOutbox.dedupeKey}, ':', 2) in (
            select ${payments.id}::text from ${payments} where ${payments.customerId} = ${id}
            union all select ${subscriptions.id}::text from ${subscriptions} where ${subscriptions.customerId} = ${id}
            union all select ${refundRequests.id}::text from ${refundRequests} where ${refundRequests.customerId} = ${id})`,
        ),
      );
    // Answers kept for a repeated request. The key stays used.
    await tx
      .update(idempotencyKeys)
      .set({ responseBody: null })
      .where(
        and(
          eq(idempotencyKeys.organizationId, customer.organizationId),
          or(
            sql`strpos(${idempotencyKeys.responseBody}::text, ${id}) > 0`,
            sql`${idempotencyKeys.responseBody} ->> 'paymentId' in ${theirPayments}`,
            // The answer to a new bill holds the merchant's id for them, not ours.
            sql`${idempotencyKeys.responseBody} ->> 'id' in (select ${paymentRequests.id}::text from ${paymentRequests} where ${paymentRequests.customerId} = ${id})`,
          ),
        ),
      );
    return { paying, live };
  });
}
