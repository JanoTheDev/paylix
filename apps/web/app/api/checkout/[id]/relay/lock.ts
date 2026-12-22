import { and, eq, isNull, lt, or } from "drizzle-orm";
import { checkoutSessions } from "@paylix/db/schema";
import type { db as dbType } from "@/lib/db";

/**
 * A relay that takes longer than this has died. It could not send any more
 * either: storing its transaction needs a lock that is still fresh.
 */
export const STALE_LOCK_MS = 60 * 1000;

/**
 * Takes the relay lock of a checkout, for as long as one request prepares the
 * payment. Answers the time stamp that proves who holds it, or null when
 * another request does. A single UPDATE, so exactly one caller wins.
 */
export async function acquireRelayLock(
  db: Pick<typeof dbType, "update">,
  sessionId: string,
): Promise<Date | null> {
  const now = new Date();
  const [taken] = await db
    .update(checkoutSessions)
    .set({ relayInFlightAt: now })
    .where(
      and(
        eq(checkoutSessions.id, sessionId),
        isNull(checkoutSessions.relayTxHash),
        or(
          isNull(checkoutSessions.relayInFlightAt),
          lt(checkoutSessions.relayInFlightAt, new Date(now.getTime() - STALE_LOCK_MS)),
        ),
      ),
    )
    .returning({ id: checkoutSessions.id });
  return taken ? now : null;
}

/** Gives the lock back, unless somebody else took it over in the meantime. */
export async function releaseRelayLock(
  db: Pick<typeof dbType, "update">,
  sessionId: string,
  lock: Date,
): Promise<void> {
  await db
    .update(checkoutSessions)
    .set({ relayInFlightAt: null })
    .where(
      and(eq(checkoutSessions.id, sessionId), eq(checkoutSessions.relayInFlightAt, lock)),
    );
}
