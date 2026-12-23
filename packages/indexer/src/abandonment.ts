/**
 * Checkouts nobody finished: mails buyers who left after giving their address,
 * and frees the ones whose transaction can no longer land.
 */
import { createElement } from "react";
import { createDb } from "@paylix/db/client";
import { hasConfirmedOwner } from "@paylix/db/confirmed-owner";
import { releaseRelay } from "@paylix/db/relay-state";
import { checkoutSessions, customers, paymentRequests, products, unmatchedEvents } from "@paylix/db/schema";
import { enqueueWebhook } from "@paylix/db/webhook-outbox";
import { and, eq, gt, inArray, isNotNull, isNull, lte, ne, notExists, or, sql } from "drizzle-orm";
import { appUrl } from "./app-url";
import { config, deployments } from "./config";
import { isDisposableEmail, normalizeEmail } from "./email-normalize";
import { CheckoutAbandonedEmail } from "./emails/checkout-abandoned";
import { customerOptedIn, unsubscribeUrl } from "./emails/customer-prefs";
import { loadEmailBranding } from "./emails/load-branding";
import { isNotificationEnabled } from "./emails/notifications-enabled";
import { enqueueEmail, hasRecoveryMailsLeft, RECOVERY_KIND, registerEmailKind } from "./emails/outbox";
import { isChainCaughtUp } from "./listener";

const db = createDb(config.databaseUrl);

const HOUR_MS = 60 * 60 * 1000;
const ago = (hours: number) => new Date(Date.now() - hours * HOUR_MS);
/** A payment signature lives one hour, so a transaction this old cannot succeed. */
const RELAY_DEAD_HOURS = 2;
/** Older ones are not reminded any more. */
const RECOVERY_HOURS = 72;
/** A payment sent at the last moment still has to be read from the chain. */
const EXPIRY_GRACE_MS = 10 * 60 * 1000;

export async function runCheckoutRecoveryTick(): Promise<{ scanned: number }> {
  await releaseDeadRelays();
  await expireSessions();

  const isDue = and(
    eq(checkoutSessions.status, "abandoned"),
    isNotNull(checkoutSessions.buyerEmail),
    isNull(checkoutSessions.recoveryEmailSentAt),
    // A bill has reminders of its own, which the merchant can switch off.
    isNull(checkoutSessions.paymentRequestId),
    // Not somebody who closed the tab a moment ago, and not last month's.
    lte(checkoutSessions.viewedAt, ago(1)),
    gt(checkoutSessions.viewedAt, ago(RECOVERY_HOURS)),
  );
  const rows = await db
    .select({ id: checkoutSessions.id })
    .from(checkoutSessions)
    .where(isDue)
    .limit(50);
  for (const { id } of rows) {
    await db.transaction(async (tx) => {
      const [session] = await tx
        .update(checkoutSessions)
        .set({ recoveryEmailSentAt: new Date() })
        .where(and(eq(checkoutSessions.id, id), isDue))
        .returning({
          organizationId: checkoutSessions.organizationId,
          buyerEmail: checkoutSessions.buyerEmail,
        });
      if (!session) return;
      await enqueueEmail(tx, {
        kind: RECOVERY_KIND,
        dedupeKey: `checkout-recovery:${id}`,
        organizationId: session.organizationId,
        recipient: session.buyerEmail,
        data: { sessionId: id },
      });
    });
  }
  return { scanned: rows.length };
}

async function releaseDeadRelays(): Promise<void> {
  const dead = await db
    .select({ id: checkoutSessions.id, hash: checkoutSessions.relayTxHash })
    .from(checkoutSessions)
    .where(
      and(
        eq(checkoutSessions.status, "relaying"),
        // Otherwise the payment may be there, only not read yet.
        inArray(checkoutSessions.networkKey, caughtUp()),
        isNotNull(checkoutSessions.relayTxHash),
        lte(checkoutSessions.relayedAt, ago(RELAY_DEAD_HOURS)),
        // The payment was read, but could not be written yet: the money is there.
        notExists(
          db
            .select({ id: unmatchedEvents.id })
            .from(unmatchedEvents)
            .where(eq(unmatchedEvents.txHash, checkoutSessions.relayTxHash)),
        ),
      ),
    )
    .limit(50);
  for (const { id, hash } of dead) {
    if (hash && (await db.transaction((tx) => releaseRelay(tx, id, hash)))) {
      console.warn(`[Checkout] ${id} released: ${hash} did not confirm in ${RELAY_DEAD_HOURS} h`);
    }
  }
}

const caughtUp = () => deployments.map((d) => d.networkKey).filter(isChainCaughtUp);

/** Closes what ran out of time, and tells the shop. */
async function expireSessions(): Promise<void> {
  const isOver = and(
    // Bitcoin payments can take long; that service closes its own.
    isNull(checkoutSessions.btcReceiveAddress),
    lte(checkoutSessions.expiresAt, new Date(Date.now() - EXPIRY_GRACE_MS)),
    isNull(checkoutSessions.relayTxHash),
    or(
      isNull(checkoutSessions.relayInFlightAt),
      lte(checkoutSessions.relayInFlightAt, new Date(Date.now() - EXPIRY_GRACE_MS)),
    ),
    or(
      eq(checkoutSessions.status, "awaiting_currency"),
      and(
        inArray(checkoutSessions.networkKey, caughtUp()),
        or(
          inArray(checkoutSessions.status, ["active", "viewed"]),
          and(
            eq(checkoutSessions.status, "abandoned"),
            // The reminder is looked for among the abandoned ones.
            or(
              isNull(checkoutSessions.buyerEmail),
              isNotNull(checkoutSessions.recoveryEmailSentAt),
              isNotNull(checkoutSessions.paymentRequestId),
              isNull(checkoutSessions.viewedAt),
              lte(checkoutSessions.viewedAt, ago(RECOVERY_HOURS)),
            ),
          ),
        ),
      ),
    ),
  );
  await db.transaction(async (tx) => {
    const ids = tx
      .select({ id: checkoutSessions.id })
      .from(checkoutSessions)
      .where(isOver)
      .limit(200)
      .for("update", { skipLocked: true });
    const expired = await tx
      .update(checkoutSessions)
      .set({ status: "expired" })
      .where(inArray(checkoutSessions.id, ids))
      .returning();
    // Paid through another checkout: the shop has that news already.
    const paidBills = await tx
      .select({ id: paymentRequests.id })
      .from(paymentRequests)
      .where(
        and(
          inArray(
            paymentRequests.id,
            expired.flatMap((session) => session.paymentRequestId ?? []),
          ),
          eq(paymentRequests.status, "paid"),
        ),
      );
    for (const session of expired) {
      if (paidBills.some((bill) => bill.id === session.paymentRequestId)) continue;
      // Left over from before this existed: nobody waits for that news.
      if (session.expiresAt < ago(24 + RECOVERY_HOURS)) continue;
      await enqueueWebhook(tx, {
        organizationId: session.organizationId,
        livemode: session.livemode,
        event: "checkout.expired",
        data: {
          checkoutId: session.id,
          productId: session.productId,
          customerId: session.customerId,
          expiresAt: session.expiresAt.toISOString(),
          metadata: session.metadata ?? {},
        },
      });
    }
  });
}

registerEmailKind(RECOVERY_KIND, {
  async prepare(row) {
    const [found] = await db
      .select({ session: checkoutSessions, productName: products.name })
      .from(checkoutSessions)
      .innerJoin(products, eq(products.id, checkoutSessions.productId))
      .where(eq(checkoutSessions.id, String(row.data.sessionId)));
    if (!found || !row.recipient) return { skip: "checkout is gone" };
    const { session, productName } = found;
    const sameBuyer = sql`lower(${checkoutSessions.buyerEmail}) = lower(${row.recipient})`;

    if (isDisposableEmail(normalizeEmail(row.recipient))) return { skip: "disposable address" };
    if (!(await isNotificationEnabled(session.organizationId, "checkoutRecovery"))) {
      return { skip: "switched off by the merchant" };
    }
    if (!(await hasConfirmedOwner(db, session.organizationId))) {
      return { skip: "no owner has confirmed an address" };
    }
    // Dropped, not kept for tomorrow: a flood of them would stand before the shop's other mails.
    if (!(await hasRecoveryMailsLeft(session.organizationId))) return { skip: "enough of these today" };
    // They paid, or have started again.
    const [other] = await db
      .select({ id: checkoutSessions.id })
      .from(checkoutSessions)
      .where(
        and(
          eq(checkoutSessions.organizationId, session.organizationId),
          eq(checkoutSessions.productId, session.productId),
          eq(checkoutSessions.livemode, session.livemode),
          ne(checkoutSessions.id, session.id),
          sameBuyer,
          or(
            gt(checkoutSessions.createdAt, session.createdAt),
            gt(checkoutSessions.completedAt, session.createdAt),
          ),
        ),
      )
      .limit(1);
    if (!["abandoned", "expired"].includes(session.status) || other) return { skip: "buyer came back" };

    const known = await db
      .select({ id: customers.id })
      .from(customers)
      .where(
        and(
          eq(customers.organizationId, session.organizationId),
          eq(customers.livemode, session.livemode),
          isNull(customers.deletedAt),
          sql`lower(${customers.email}) = lower(${row.recipient})`,
        ),
      );
    for (const { id } of known) {
      if (!(await customerOptedIn(id, "abandonment"))) return { skip: "customer unsubscribed" };
    }
    const leave = known[0] ? unsubscribeUrl(known[0].id, "abandonment") : null;
    const branding = await loadEmailBranding(session.organizationId);
    return {
      mail: {
        to: row.recipient,
        replyTo: branding.supportEmail,
        unsubscribeUrl: leave,
        subject: `Finish your ${productName} checkout`,
        body: createElement(CheckoutAbandonedEmail, {
          productName,
          restartUrl: appUrl(`/checkout/restart/${session.id}`),
          branding: { ...branding, unsubscribeUrl: leave },
        }),
      },
    };
  },
});
