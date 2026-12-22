import { customers, refundRequests } from "@paylix/db/schema";
import { and, eq, getTableColumns } from "drizzle-orm";
import { apiRoute } from "@/lib/api-route";
import { refundRequestStatusSchema } from "@/lib/api-schemas/payments";
import { db } from "@/lib/db";
import { orgScope } from "@/lib/org-scope";
import { listResponse, pageOf, readChoice, readPage } from "../_shared/pagination";

export const GET = apiRoute({ allowKey: true }, async (request, caller) => {
  const scope = orgScope(refundRequests, caller);
  const status = readChoice(
    new URL(request.url).searchParams,
    "status",
    refundRequestStatusSchema.options,
  );
  if (!status.ok) return status.response;
  // The dashboard page asks without a limit and has no paging of its own.
  const page = await readPage(request, refundRequests, scope, { fallback: 500 });
  if (!page.ok) return page.response;

  const rows = await db
    // The merchant's own customer id, as in every other list.
    .select({ ...getTableColumns(refundRequests), customerId: customers.customerId })
    .from(refundRequests)
    .innerJoin(customers, eq(customers.id, refundRequests.customerId))
    .where(
      and(
        scope,
        status.value ? eq(refundRequests.status, status.value) : undefined,
        page.value.where,
      ),
    )
    .orderBy(...page.value.orderBy)
    .limit(page.value.limit + 1);
  const list = pageOf(rows, page.value);
  return listResponse(list.rows, list.hasMore);
});
