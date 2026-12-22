import { refunds } from "@paylix/db/schema";
import { and, eq } from "drizzle-orm";
import { apiError } from "@/lib/api-error";
import { apiRoute } from "@/lib/api-route";
import { db } from "@/lib/db";
import { orgScope } from "@/lib/org-scope";
import { isUuid, listResponse, pageOf, readPage } from "../_shared/pagination";

export const GET = apiRoute({ allowKey: true }, async (request, caller) => {
  const scope = orgScope(refunds, caller);
  const paymentId = new URL(request.url).searchParams.get("paymentId");
  if (paymentId && !isUuid(paymentId)) {
    return apiError("validation_failed", "paymentId must be the id of a payment", 400);
  }
  const page = await readPage(request, refunds, scope);
  if (!page.ok) return page.response;

  const rows = await db
    .select()
    .from(refunds)
    .where(
      and(scope, paymentId ? eq(refunds.paymentId, paymentId) : undefined, page.value.where),
    )
    .orderBy(...page.value.orderBy)
    .limit(page.value.limit + 1);
  const list = pageOf(rows, page.value);
  return listResponse(list.rows, list.hasMore, "refunds");
});
