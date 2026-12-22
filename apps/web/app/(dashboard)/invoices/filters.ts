import { invoices } from "@paylix/db/schema";
import { and, ilike, or, type SQL } from "drizzle-orm";
import { contains } from "@/lib/list-page";
import { type Ctx, orgScope } from "@/lib/org-scope";

/** What the search above the list means, for the list and the file. */
export function invoiceFilter(ctx: Ctx, q: string): SQL {
  const like = contains(q);
  return and(
    orgScope(invoices, ctx),
    q
      ? or(
          ilike(invoices.number, like),
          ilike(invoices.customerEmail, like),
          ilike(invoices.customerName, like),
        )
      : undefined,
  ) as SQL;
}
