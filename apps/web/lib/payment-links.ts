import { checkoutSessions, paymentLinks } from "@paylix/db/schema";
import { and, eq, inArray, sql } from "drizzle-orm";
import { db } from "./db";

/**
 * How often a link was paid. A payment on its way counts, a visit does not.
 * Use it as a column when selecting from payment_links.
 */
export const paidThroughLink = sql<number>`(
  select count(*)::int from ${checkoutSessions}
  where ${checkoutSessions.paymentLinkId} = "payment_links"."id"
    and ${inArray(checkoutSessions.status, ["completed", "relaying"])}
)`;

/** An archived link sells nothing new; a checkout that is already open stays payable. */
export async function isPaymentLinkActive(linkId: string): Promise<boolean> {
  const [row] = await db
    .select({ isActive: paymentLinks.isActive })
    .from(paymentLinks)
    .where(eq(paymentLinks.id, linkId));
  return !!row?.isActive;
}

/** False once a limited link has been paid as often as it may be. */
export async function paymentLinkHasRoom(linkId: string): Promise<boolean> {
  const [row] = await db
    .select({ id: paymentLinks.id })
    .from(paymentLinks)
    .where(
      and(
        eq(paymentLinks.id, linkId),
        sql`(${paymentLinks.maxRedemptions} is null or ${paidThroughLink} < ${paymentLinks.maxRedemptions})`,
      ),
    );
  return !!row;
}

export function paymentLinkUrl(linkId: string): string {
  return `${process.env.BETTER_AUTH_URL || "http://localhost:3000"}/pay/${linkId}`;
}

/** The largest number the redemption columns can hold. */
export const MAX_INT32 = 2_147_483_647;
