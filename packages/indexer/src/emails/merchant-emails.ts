import { createElement } from "react";
import { createDb } from "@paylix/db/client";
import { type EmailOutbox, emailOutbox, member, type NotificationKind, user } from "@paylix/db/schema";
import { and, asc, desc, eq, isNotNull, type SQL, sql } from "drizzle-orm";
import { appUrl } from "../app-url";
import { config } from "../config";
import { MerchantNoticeEmail } from "./merchant-notice";
import { isNotificationEnabled } from "./notifications-enabled";
import { type Prepared, registerEmailKind } from "./outbox";

const db = createDb(config.databaseUrl);

/** A busy team gets one mail an hour per subject, with everything in it. */
const QUIET_MS = 60 * 60 * 1000;
const MAX_LINES = 20;

const NOTICES = {
  "merchant-payment": {
    setting: "merchantPayment",
    title: (n: number) => (n === 1 ? "You received a payment" : `You received ${n} payments`),
    path: "/payments",
  },
  "merchant-renewal-failed": {
    setting: "merchantRenewalFailed",
    title: (n: number) => (n === 1 ? "A renewal failed" : `${n} renewals failed`),
    path: "/subscribers",
  },
  "merchant-refund-requested": {
    setting: "merchantRefundRequested",
    title: (n: number) =>
      n === 1 ? "A customer asks for a refund" : `${n} customers ask for a refund`,
    path: "/refund-requests",
  },
  "merchant-webhook-failing": {
    setting: "merchantWebhookFailing",
    title: (n: number) =>
      n === 1 ? "A webhook endpoint is failing" : `${n} webhook endpoints are failing`,
    path: "/webhooks",
  },
} as const satisfies Record<
  string,
  { setting: NotificationKind; title: (n: number) => string; path: string }
>;
type Notice = keyof typeof NOTICES;

const isPrivileged = (role: SQL) =>
  sql`string_to_array(replace(${role}, ' ', ''), ',') && ARRAY['owner', 'admin']`;

/**
 * Writes one row per owner and admin for every row of `found`, which has the
 * columns organization_id, subject_key, line and livemode. What was written
 * before is ignored, so looking twice is harmless.
 */
const notify = (kind: Notice, found: SQL) => sql`
  WITH found AS (${found})
  INSERT INTO email_outbox (kind, dedupe_key, organization_id, recipient, data)
  SELECT ${kind}::text, ${kind}::text || ':' || found.subject_key || ':' || u.id,
    found.organization_id, u.email,
    jsonb_build_object('line', found.line || CASE WHEN found.livemode THEN '' ELSE ' (test mode)' END)
  FROM found
  JOIN member m ON m.organization_id = found.organization_id
    AND ${isPrivileged(sql`m.role`)}
  JOIN "user" u ON u.id = m.user_id
  ON CONFLICT (dedupe_key) DO NOTHING`;

const WHO = sql`coalesce(c.email, c.customer_id)`;
const MONEY = sql`to_char(p.amount / 100.0, 'FM999999999990.00') || ' ' || p.token`;

/** Finds what the teams should hear about. */
export async function collectMerchantNotices(): Promise<void> {
  await db.execute(
    notify(
      "merchant-payment",
      sql`SELECT p.organization_id, p.id::text AS subject_key, p.livemode,
        ${MONEY} || ' for ' || pr.name || ' from ' || ${WHO} AS line
      FROM merchant_profiles mp
      JOIN payments p ON p.organization_id = mp.organization_id
        AND p.status = 'confirmed' AND p.created_at > now() - interval '1 hour'
      JOIN products pr ON pr.id = p.product_id
      JOIN customers c ON c.id = p.customer_id
      WHERE mp.notifications_enabled
        AND mp.notification_preferences->>'merchantPayment' = 'true'`,
    ),
  );
  await db.execute(
    notify(
      "merchant-renewal-failed",
      sql`SELECT s.organization_id, s.id::text || ':' || extract(epoch FROM s.past_due_since) AS subject_key,
        s.livemode, pr.name || ', ' || ${WHO} || ': the payment could not be collected' AS line
      FROM subscriptions s
      JOIN products pr ON pr.id = s.product_id
      JOIN customers c ON c.id = s.customer_id
      WHERE s.status = 'past_due' AND s.past_due_since > now() - interval '1 day'`,
    ),
  );
  await db.execute(
    notify(
      "merchant-refund-requested",
      sql`SELECT r.organization_id, r.id::text AS subject_key, r.livemode,
        to_char(r.amount / 100.0, 'FM999999999990.00') || ' ' || p.token || ' for ' || pr.name
          || ' by ' || ${WHO} || coalesce(': ' || left(r.reason, 200), '') AS line
      FROM refund_requests r
      JOIN payments p ON p.id = r.payment_id
      JOIN products pr ON pr.id = p.product_id
      JOIN customers c ON c.id = r.customer_id
      WHERE r.status = 'pending' AND r.created_at > now() - interval '1 day'`,
    ),
  );
  // Told once per outage. A day without news in between ends it.
  await db.execute(sql`
    UPDATE webhooks w SET failure_notified_at = NULL
    WHERE w.failure_notified_at < now() - interval '1 day'
      AND EXISTS (SELECT 1 FROM webhook_deliveries d WHERE d.webhook_id = w.id
        AND d.status = 'delivered' AND d.created_at > w.failure_notified_at)`);
  // The fourth attempt is about 35 minutes after the first.
  await db.execute(
    notify(
      "merchant-webhook-failing",
      sql`UPDATE webhooks w SET failure_notified_at = now()
      WHERE w.is_active AND w.failure_notified_at IS NULL
        AND EXISTS (SELECT 1 FROM webhook_deliveries d WHERE d.webhook_id = w.id
          AND d.status <> 'delivered' AND d.attempts >= 4 AND d.created_at > now() - interval '1 day')
        AND NOT EXISTS (SELECT 1 FROM webhook_deliveries d WHERE d.webhook_id = w.id
          AND d.status = 'delivered' AND d.created_at > now() - interval '30 minutes')
      RETURNING w.organization_id, w.livemode,
        w.id::text || ':' || extract(epoch FROM w.failure_notified_at) AS subject_key,
        w.url || ' has not accepted events for over half an hour' AS line`,
    ),
  );
}

async function prepare(row: EmailOutbox): Promise<Prepared> {
  const kind = row.kind as Notice;
  const { setting, title, path } = NOTICES[kind];
  if (!row.organizationId || !row.recipient) return { skip: "nobody to send to" };
  if (!(await isNotificationEnabled(row.organizationId, setting))) {
    return { skip: "switched off" };
  }
  // The row may have waited for hours, and its reader may have left the team.
  const [reader] = await db
    .select({ id: member.id })
    .from(member)
    .innerJoin(user, eq(user.id, member.userId))
    .where(
      and(
        eq(member.organizationId, row.organizationId),
        eq(user.email, row.recipient),
        isPrivileged(sql`${member.role}`),
      ),
    )
    .limit(1);
  if (!reader) return { skip: "no longer an owner or admin" };
  const sameMail = and(
    eq(emailOutbox.organizationId, row.organizationId),
    eq(emailOutbox.kind, kind),
    eq(emailOutbox.recipient, row.recipient),
  );
  const [last] = await db
    .select({ sentAt: emailOutbox.sentAt })
    .from(emailOutbox)
    .where(and(sameMail, isNotNull(emailOutbox.sentAt)))
    .orderBy(desc(emailOutbox.sentAt))
    .limit(1);
  const free = (last?.sentAt?.getTime() ?? 0) + QUIET_MS;
  if (free > Date.now()) return { waitUntil: new Date(free) };

  const open = await db
    .select({ id: emailOutbox.id, data: emailOutbox.data })
    .from(emailOutbox)
    .where(and(sameMail, isNotNull(emailOutbox.nextAttemptAt)))
    .orderBy(asc(emailOutbox.createdAt), asc(emailOutbox.id));
  // The oldest row sends for all of them, whoever holds the others.
  if (open[0]?.id !== row.id) return { waitUntil: new Date(Date.now() + 60_000) };

  return {
    covers: open.map((other) => other.id),
    mail: {
      to: row.recipient,
      subject: title(open.length),
      body: createElement(MerchantNoticeEmail, {
        title: title(open.length),
        lines: open.slice(0, MAX_LINES).map((other) => String(other.data.line)),
        more: Math.max(0, open.length - MAX_LINES),
        url: appUrl(path),
        settingsUrl: appUrl("/settings"),
      }),
    },
  };
}

for (const kind of Object.keys(NOTICES)) registerEmailKind(kind, { prepare });
