import { and, eq } from "drizzle-orm";
import type { Database } from "./client";
import { member, user } from "./schema";

/**
 * Whether an owner of the team has shown that their mail address is theirs. Else
 * anybody could register, call the team after a known shop and have us mail
 * its bills to strangers.
 */
export async function hasConfirmedOwner(
  db: Pick<Database, "select">,
  organizationId: string,
): Promise<boolean> {
  const [owner] = await db
    .select({ id: member.id })
    .from(member)
    .innerJoin(user, eq(user.id, member.userId))
    .where(
      and(
        eq(member.organizationId, organizationId),
        eq(member.role, "owner"),
        eq(user.emailVerified, true),
      ),
    )
    .limit(1);
  return owner !== undefined;
}
