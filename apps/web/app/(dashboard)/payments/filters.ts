import { customers, invoices, payments, products } from "@paylix/db/schema";
import { and, eq, gt, ilike, inArray, or, type SQL, sql } from "drizzle-orm";
import { isUuid } from "@/app/api/_shared/pagination";
import { db } from "@/lib/db";
import { contains } from "@/lib/list-page";
import { type Ctx, orgScope } from "@/lib/org-scope";

/** What the search and the status above the list mean, for the list and the file. */
export function paymentFilter(ctx: Ctx, q: string, state?: string | null): SQL {
  const parts: (SQL | undefined)[] = [orgScope(payments, ctx)];
  if (state === "refunded") parts.push(gt(payments.refundedCents, 0));
  if (state === "confirmed" || state === "pending") parts.push(eq(payments.status, state));
  if (q) {
    const like = contains(q);
    parts.push(
      or(
        // Hashes are kept in small letters. Solana's are not, so both are asked.
        inArray(payments.txHash, [q, q.toLowerCase()]),
        isUuid(q) ? eq(payments.id, q) : undefined,
        inArray(
          payments.customerId,
          db
            .select({ id: customers.id })
            .from(customers)
            .where(
              and(
                orgScope(customers, ctx),
                or(
                  ilike(customers.email, like),
                  ilike(customers.customerId, like),
                  ilike(customers.walletAddress, like),
                  ilike(sql`concat_ws(' ', ${customers.firstName}, ${customers.lastName})`, like),
                ),
              ),
            ),
        ),
        inArray(
          payments.productId,
          db
            .select({ id: products.id })
            .from(products)
            .where(and(orgScope(products, ctx), ilike(products.name, like))),
        ),
        inArray(
          payments.id,
          db
            .select({ id: invoices.paymentId })
            .from(invoices)
            .where(and(orgScope(invoices, ctx), ilike(invoices.number, like))),
        ),
      ),
    );
  }
  return and(...parts) as SQL;
}
