import { customers, payments, products, refundRequests } from "@paylix/db/schema";
import { and, eq } from "drizzle-orm";
import { db } from "@/lib/db";
import { readListPage, type SearchParams } from "@/lib/list-page";
import { orgScope } from "@/lib/org-scope";
import { getActiveOrgOrRedirect, hasRole } from "@/lib/require-active-org";
import RefundRequestsView from "./refund-requests-view";

export default async function RefundRequestsPage({ searchParams }: { searchParams: SearchParams }) {
  const ctx = await getActiveOrgOrRedirect();
  const scope = orgScope(refundRequests, ctx);
  const list = await readListPage("/refund-requests", searchParams, refundRequests, scope);
  const status = refundRequests.status.enumValues.find((s) => s === list.params.get("status"));
  const found = await db
    .select({
      id: refundRequests.id,
      paymentId: refundRequests.paymentId,
      amount: refundRequests.amount,
      reason: refundRequests.reason,
      merchantReason: refundRequests.merchantReason,
      status: refundRequests.status,
      createdAt: refundRequests.createdAt,
      token: payments.token,
      productName: products.name,
      customerEmail: customers.email,
      customerWallet: customers.walletAddress,
    })
    .from(refundRequests)
    .innerJoin(payments, eq(payments.id, refundRequests.paymentId))
    .innerJoin(products, eq(products.id, payments.productId))
    .innerJoin(customers, eq(customers.id, refundRequests.customerId))
    .where(and(scope, list.page.where, status ? eq(refundRequests.status, status) : undefined))
    .orderBy(...list.page.orderBy)
    .limit(list.page.limit + 1);
  return (
    <RefundRequestsView
      {...list.finish(found)}
      filtered={status !== undefined}
      canDecide={hasRole(ctx)}
    />
  );
}
