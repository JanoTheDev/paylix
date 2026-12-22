import { subscriptionStatusEnum, subscriptions } from "@paylix/db/schema";
import { and, eq, type SQL, sql } from "drizzle-orm";
import { apiRoute } from "@/lib/api-route";
import { customerIdFilter } from "@/lib/find-customer";
import { orgScope } from "@/lib/org-scope";
import { listResponse, pageOf, readChoice, readPage } from "../_shared/pagination";
import { selectSubscriptions } from "./_select";

export const GET = apiRoute({ allowKey: true }, async (request, caller) => {
  const scope = orgScope(subscriptions, caller);
  const filters: SQL[] = [scope];
  const params = new URL(request.url).searchParams;

  const customerId = params.get("customerId");
  if (customerId) filters.push(customerIdFilter(customerId));

  const status = readChoice(params, "status", subscriptionStatusEnum.enumValues);
  if (!status.ok) return status.response;
  if (status.value) filters.push(eq(subscriptions.status, status.value));

  for (const [key, value] of params) {
    const match = key.match(/^metadata\[(.+)]$/);
    if (match) {
      filters.push(
        sql`${subscriptions.metadata} @> ${JSON.stringify({ [match[1]]: value })}::jsonb`,
      );
    }
  }

  const page = await readPage(request, subscriptions, scope);
  if (!page.ok) return page.response;
  const found = await selectSubscriptions(and(...filters, page.value.where))
    .orderBy(...page.value.orderBy)
    .limit(page.value.limit + 1);
  const { rows, hasMore } = pageOf(found, page.value);
  return listResponse(rows, hasMore);
});
