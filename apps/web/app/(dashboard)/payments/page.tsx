import { customers, invoices, payments, products, unmatchedEvents } from "@paylix/db/schema";
import { and, eq } from "drizzle-orm";
import { db } from "@/lib/db";
import { readListPage, type SearchParams } from "@/lib/list-page";
import { orgScope } from "@/lib/org-scope";
import { getActiveOrgOrRedirect, hasRole } from "@/lib/require-active-org";
import { paymentFilter } from "./filters";
import PaymentsView from "./payments-view";

export default async function PaymentsPage({ searchParams }: { searchParams: SearchParams }) {
  const ctx = await getActiveOrgOrRedirect();
  const list = await readListPage("/payments", searchParams, payments, orgScope(payments, ctx));

  const [found, unmatched] = await Promise.all([
    db
      .select({
        id: payments.id,
        amount: payments.amount,
        fee: payments.fee,
        status: payments.status,
        token: payments.token,
        networkKey: payments.chain,
        txHash: payments.txHash,
        createdAt: payments.createdAt,
        productName: products.name,
        productType: products.type,
        customerEmail: customers.email,
        customerWallet: customers.walletAddress,
        invoiceHostedToken: invoices.hostedToken,
        refundedCents: payments.refundedCents,
      })
      .from(payments)
      .innerJoin(products, eq(payments.productId, products.id))
      .innerJoin(customers, eq(payments.customerId, customers.id))
      .leftJoin(invoices, eq(invoices.paymentId, payments.id))
      .where(and(paymentFilter(ctx, list.q, list.params.get("status")), list.page.where))
      .orderBy(...list.page.orderBy)
      .limit(list.page.limit + 1),
    db.$count(unmatchedEvents, orgScope(unmatchedEvents, ctx)),
  ]);

  // The file holds what the list shows, over all its pages.
  const wanted = new URLSearchParams();
  for (const name of ["q", "from", "to"]) {
    const value = list.params.get(name);
    if (value) wanted.set(name, value);
  }
  return (
    <PaymentsView
      {...list.finish(found)}
      unmatched={unmatched}
      filtered={["q", "status", "from", "to"].some((name) => list.params.has(name))}
      exportHref={`/payments/export?${wanted}`}
      canRefund={hasRole(ctx)}
    />
  );
}
