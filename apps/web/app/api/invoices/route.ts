import { customers, invoices } from "@paylix/db/schema";
import { and, eq } from "drizzle-orm";
import { apiRoute } from "@/lib/api-route";
import { db } from "@/lib/db";
import { customerIdFilter } from "@/lib/find-customer";
import { orgScope } from "@/lib/org-scope";
import { listResponse, pageOf, readPage } from "../_shared/pagination";

export const GET = apiRoute({ allowKey: true }, async (request, caller) => {
  const scope = orgScope(invoices, caller);
  const page = await readPage(request, invoices, scope, {
    by: invoices.issuedAt,
    fallback: 500,
  });
  if (!page.ok) return page.response;
  const customerId = new URL(request.url).searchParams.get("customerId");

  const rows = await db
    .select({
      id: invoices.id,
      number: invoices.number,
      totalCents: invoices.totalCents,
      currency: invoices.currency,
      issuedAt: invoices.issuedAt,
      emailStatus: invoices.emailStatus,
      hostedToken: invoices.hostedToken,
      paymentId: invoices.paymentId,
      customerId: customers.customerId,
      customerEmail: customers.email,
      customerFirstName: customers.firstName,
      customerLastName: customers.lastName,
      livemode: invoices.livemode,
    })
    .from(invoices)
    .leftJoin(customers, eq(invoices.customerId, customers.id))
    .where(
      and(scope, customerId ? customerIdFilter(customerId) : undefined, page.value.where),
    )
    .orderBy(...page.value.orderBy)
    .limit(page.value.limit + 1);
  const list = pageOf(rows, page.value);
  return listResponse(list.rows, list.hasMore, "invoices");
});
