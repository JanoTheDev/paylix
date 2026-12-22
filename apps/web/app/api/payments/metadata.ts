import { checkoutSessions, payments } from "@paylix/db/schema";
import { type SQL, sql } from "drizzle-orm";

/**
 * The metadata of a payment, one rule for reading and filtering: its own
 * values win, missing keys are filled from its checkout. A subquery and not a
 * join, so two checkouts of one payment can never double the row.
 */
export const paymentMetadata = sql`(coalesce((
  select ${checkoutSessions.metadata} from ${checkoutSessions}
  where ${checkoutSessions.paymentId} = ${payments.id}
  order by ${checkoutSessions.createdAt} limit 1
), '{}'::jsonb) || coalesce(${payments.metadata}, '{}'::jsonb))` as SQL<
  Record<string, string>
>;
