/**
 * Checkouts nobody finished: mails buyers who left after giving their address,
 * and frees the ones whose transaction can no longer land.
 */
import { createElement } from "react";
import { createDb } from "@paylix/db/client";
import { releaseRelay } from "@paylix/db/relay-state";
import { checkoutSessions, customers, products } from "@paylix/db/schema";
import { and, eq, gt, isNotNull, isNull, lte, ne, or, sql } from "drizzle-orm";
import { appUrl } from "./app-url";
import { config } from "./config";
import { isDisposableEmail, normalizeEmail } from "./email-normalize";
import { CheckoutAbandonedEmail } from "./emails/checkout-abandoned";
import { customerOptedIn, unsubscribeUrl } from "./emails/customer-prefs";
import { loadEmailBranding } from "./emails/load-branding";
import { isNotificationEnabled } from "./emails/notifications-enabled";
import { enqueueEmail, registerEmailKind } from "./emails/outbox";

const db = createDb(config.databaseUrl);

const HOUR_MS = 60 * 60 * 1000;
const ago = (hours: number) => new Date(Date.now() - hours * HOUR_MS);
/** A payment signature lives one hour, so a transaction this old cannot succeed. */
const RELAY_DEAD_HOURS = 2;

export async function runCheckoutRecoveryTick(): Promise<{ scanned: number }> {
  await releaseDeadRelays();

  const isDue = and(
    eq(checkoutSessions.status, "abandoned"),
    isNotNull(checkoutSessions.buyerEmail),
    isNull(checkoutSessions.recoveryEmailSentAt),
    // Not somebody who closed the tab a moment ago, and not last month's.
    lte(checkoutSessions.viewedAt, ago(1)),
    gt(checkoutSessions.viewedAt, ago(72)),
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
        kind: "checkout-recovery",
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
        isNotNull(checkoutSessions.relayTxHash),
        lte(checkoutSessions.relayedAt, ago(RELAY_DEAD_HOURS)),
      ),
    )
    .limit(50);
  for (const { id, hash } of dead) {
    if (hash && (await db.transaction((tx) => releaseRelay(tx, id, hash)))) {
      console.warn(`[Checkout] ${id} released: ${hash} did not confirm in ${RELAY_DEAD_HOURS} h`);
    }
  }
}

registerEmailKind("checkout-recovery", {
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
    if (session.status !== "abandoned" || other) return { skip: "buyer came back" };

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
