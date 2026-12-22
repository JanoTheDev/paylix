import { customers, invoices, payments, products, subscriptions } from "@paylix/db/schema";
import { and, desc, eq } from "drizzle-orm";
import { notFound } from "next/navigation";
import { isUuid } from "@/app/api/_shared/pagination";
import { db } from "@/lib/db";
import { orgScope } from "@/lib/org-scope";
import { getActiveOrgOrRedirect, hasRole } from "@/lib/require-active-org";
import { productOptions } from "../../product-options";
import CustomerDetailView from "./customer-detail-view";

/** Of each kind. The rest is a search away in the full list. */
const SHOWN = 50;

export default async function CustomerDetailPage({ params }: { params: Promise<{ id: string }> }) {
  const [ctx, { id }] = await Promise.all([getActiveOrgOrRedirect(), params]);
  if (!isUuid(id)) notFound();

  const [[customer], customerPayments, customerSubscriptions, customerInvoices, plans] =
    await Promise.all([
      db
        .select({
          id: customers.id,
          customerId: customers.customerId,
          firstName: customers.firstName,
          lastName: customers.lastName,
          email: customers.email,
          phone: customers.phone,
          walletAddress: customers.walletAddress,
          country: customers.country,
          taxId: customers.taxId,
          source: customers.source,
          metadata: customers.metadata,
          createdAt: customers.createdAt,
          deletedAt: customers.deletedAt,
        })
        .from(customers)
        .where(and(eq(customers.id, id), orgScope(customers, ctx))),
      db
        .select({
          id: payments.id,
          amount: payments.amount,
          refundedCents: payments.refundedCents,
          status: payments.status,
          token: payments.token,
          networkKey: payments.chain,
          txHash: payments.txHash,
          createdAt: payments.createdAt,
          productName: products.name,
        })
        .from(payments)
        .innerJoin(products, eq(payments.productId, products.id))
        .where(and(eq(payments.customerId, id), orgScope(payments, ctx)))
        .orderBy(desc(payments.createdAt), desc(payments.id))
        .limit(SHOWN),
      db
        .select({
          id: subscriptions.id,
          status: subscriptions.status,
          createdAt: subscriptions.createdAt,
          nextChargeDate: subscriptions.nextChargeDate,
          trialEndsAt: subscriptions.trialEndsAt,
          isGift: subscriptions.isGift,
          productName: products.name,
          pausedBy: subscriptions.pausedBy,
          cancelAtPeriodEnd: subscriptions.cancelAtPeriodEnd,
          cancelScheduledBy: subscriptions.cancelScheduledBy,
        })
        .from(subscriptions)
        .innerJoin(products, eq(subscriptions.productId, products.id))
        .where(and(eq(subscriptions.customerId, id), orgScope(subscriptions, ctx)))
        .orderBy(desc(subscriptions.createdAt), desc(subscriptions.id))
        .limit(SHOWN),
      db
        .select({
          id: invoices.id,
          number: invoices.number,
          customerName: invoices.customerName,
          customerEmail: invoices.customerEmail,
          taxCents: invoices.taxCents,
          totalCents: invoices.totalCents,
          currency: invoices.currency,
          issuedAt: invoices.issuedAt,
          emailStatus: invoices.emailStatus,
          hostedToken: invoices.hostedToken,
        })
        .from(invoices)
        .where(and(eq(invoices.customerId, id), orgScope(invoices, ctx)))
        .orderBy(desc(invoices.issuedAt), desc(invoices.id))
        .limit(SHOWN),
      productOptions(ctx, "subscription"),
    ]);
  if (!customer) notFound();

  return (
    <CustomerDetailView
      customer={{ ...customer, metadata: customer.metadata ?? {} }}
      payments={customerPayments}
      subscriptions={customerSubscriptions}
      invoices={customerInvoices}
      plans={plans}
      shown={SHOWN}
      canManage={hasRole(ctx)}
    />
  );
}
