import { customers } from "@paylix/db/schema";
import { and, desc, eq, isNull, or, type SQL } from "drizzle-orm";
import { isUuid } from "@/app/api/_shared/pagination";
import { db } from "./db";
import { type Ctx, orgScope } from "./org-scope";

/** Matches the merchant's own customer id or ours. */
export function customerIdFilter(id: string): SQL {
  const own = eq(customers.customerId, id);
  return (isUuid(id) ? or(eq(customers.id, id), own) : own) as SQL;
}

/**
 * One customer by the merchant's own id or ours. Ours wins, so an own id that
 * looks like another customer's uuid cannot take its place.
 */
export async function findCustomer(
  scope: Ctx,
  id: string,
  options: { includeDeleted?: boolean } = {},
): Promise<typeof customers.$inferSelect | null> {
  const [row] = await db
    .select()
    .from(customers)
    .where(
      and(
        customerIdFilter(id),
        orgScope(customers, scope),
        options.includeDeleted ? undefined : isNull(customers.deletedAt),
      ),
    )
    .orderBy(...(isUuid(id) ? [desc(eq(customers.id, id))] : []))
    .limit(1);
  return row ?? null;
}
