import { customers, paymentRequests } from "@paylix/db/schema";
import { and, eq, ilike, inArray, lt, or, type SQL, sql } from "drizzle-orm";
import { isUuid } from "@/app/api/_shared/pagination";
import { db } from "@/lib/db";
import { contains } from "@/lib/list-page";
import { type Ctx, orgScope } from "@/lib/org-scope";

/** What the search and the status above the list mean, for the list and the file. */
export function requestFilter(ctx: Ctx, q: string, state?: string | null): SQL {
  const parts: (SQL | undefined)[] = [orgScope(paymentRequests, ctx)];
  if (state === "open" || state === "paid" || state === "void") {
    parts.push(eq(paymentRequests.status, state));
  }
  if (state === "overdue") {
    parts.push(eq(paymentRequests.status, "open"), lt(paymentRequests.dueAt, new Date()));
  }
  if (q) {
    const like = contains(q);
    parts.push(
      or(
        isUuid(q) ? eq(paymentRequests.id, q) : undefined,
        ilike(paymentRequests.recipientName, like),
        ilike(paymentRequests.recipientEmail, like),
        // Only the words of the lines, not the names of their fields.
        sql`exists (select 1 from jsonb_array_elements(${paymentRequests.lines}) line where line->>'description' ilike ${like})`,
        inArray(
          paymentRequests.customerId,
          db
            .select({ id: customers.id })
            .from(customers)
            .where(and(orgScope(customers, ctx), ilike(customers.customerId, like))),
        ),
      ),
    );
  }
  return and(...parts) as SQL;
}
