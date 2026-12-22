import { createHmac } from "node:crypto";
import { createDb } from "@paylix/db/client";
import { webhookDeliveries, webhooks } from "@paylix/db/schema";
import { enqueueWebhook } from "@paylix/db/webhook-outbox";
import { and, eq, ne, or, sql } from "drizzle-orm";
import { config } from "./config";
import { postWebhook } from "./post-webhook";

const db = createDb(config.databaseUrl);

const TICK_MS = 1_000;
// Longer than one attempt can take, so only a crashed sender loses its rows.
const LOCK_SECONDS = 30;
const MAX_IN_FLIGHT = 200;
const MAX_PER_ENDPOINT = 5;
const MAX_PER_TEAM = 20;

// Waits after attempt 1, 2, ...: eight attempts over about two and a half days.
const RETRY_DELAYS_SECONDS = [60, 300, 1_800, 7_200, 43_200, 86_400, 86_400];
const GIVE_UP_AFTER = "3 days";

export function getNextRetryTime(attempt: number, now = Date.now()): Date | null {
  const delay = RETRY_DELAYS_SECONDS[attempt - 1];
  return delay === undefined ? null : new Date(now + delay * 1000);
}

/**
 * `t=<unix seconds>,v1=<hmac of "t.payload">`. While a secret is being
 * replaced there is a second `v1` made with the old one. It comes last because
 * SDK 0.1.0 reads only the last.
 */
export function signWebhookPayload(
  secrets: string[],
  payload: string,
  tsSeconds = Math.floor(Date.now() / 1000),
): string {
  const macs = secrets.map(
    (secret) =>
      `v1=${createHmac("sha256", secret).update(`${tsSeconds}.${payload}`).digest("hex")}`,
  );
  return [`t=${tsSeconds}`, ...macs].join(",");
}

interface DueDelivery extends Record<string, unknown> {
  id: string;
  event_id: string;
  event: string;
  payload: Record<string, unknown>;
  attempts: number;
  livemode: boolean;
  url: string;
  secret: string;
  previous_secret: string | null;
}

/**
 * Takes due deliveries for this process. Rows already being sent count towards
 * the limits, here and in every other sender, so an endpoint that hangs holds
 * at most its own few places.
 *
 * shortcut: ranks every due row each time, fine up to some 100,000 waiting
 * rows; beyond that keep a queue position per endpoint.
 */
async function claimDue(limit: number): Promise<DueDelivery[]> {
  return db.execute<DueDelivery>(sql`
    WITH due AS (
      SELECT d.id, d.next_retry_at, w.organization_id,
        coalesce(d.locked_until > now(), false) AS sending,
        row_number() OVER (
          PARTITION BY d.webhook_id
          ORDER BY coalesce(d.locked_until > now(), false) DESC, d.next_retry_at, d.id
        ) AS endpoint_place
      FROM webhook_deliveries d
      JOIN webhooks w ON w.id = d.webhook_id AND w.is_active
      WHERE d.status IN ('pending', 'failed') AND d.next_retry_at <= now()
    ), allowed AS (
      SELECT *, row_number() OVER (
        PARTITION BY organization_id
        ORDER BY sending DESC, endpoint_place, next_retry_at
      ) AS team_place
      FROM due WHERE endpoint_place <= ${MAX_PER_ENDPOINT}
    ), picked AS (
      SELECT id FROM allowed
      WHERE NOT sending AND team_place <= ${MAX_PER_TEAM}
      ORDER BY endpoint_place, next_retry_at
      LIMIT ${limit}
    )
    UPDATE webhook_deliveries d
    SET locked_until = now() + make_interval(secs => ${LOCK_SECONDS})
    FROM picked, webhooks w
    WHERE d.id = picked.id AND w.id = d.webhook_id
      -- Checked again on the locked row: another sender may have been first.
      AND d.status IN ('pending', 'failed') AND d.next_retry_at <= now()
      AND (d.locked_until IS NULL OR d.locked_until <= now())
    RETURNING d.id, d.event_id, d.event, d.payload, d.attempts, d.livemode,
      w.url, w.secret,
      CASE WHEN w.previous_secret_expires_at > now() THEN w.previous_secret END AS previous_secret
  `);
}

function describeError(err: unknown): string {
  const { code, message } = err as NodeJS.ErrnoException;
  return code && code !== "EBLOCKED" ? code : message;
}

async function deliver(row: DueDelivery): Promise<void> {
  // Rows from before events had an id get theirs here.
  const body = JSON.stringify({ id: row.event_id, livemode: row.livemode, ...row.payload });
  const secrets = row.previous_secret ? [row.secret, row.previous_secret] : [row.secret];

  let httpStatus: number | null = null;
  let responseBody: string | null = null;
  let error: string | null = null;
  try {
    const response = await postWebhook(row.url, body, signWebhookPayload(secrets, body));
    httpStatus = response.status;
    responseBody = response.body;
    if (response.status >= 300 && response.status < 400) error = "redirect_not_followed";
    else if (response.status < 200 || response.status >= 300) error = `http_${response.status}`;
  } catch (err) {
    error = describeError(err);
  }

  if (error === null) {
    await db
      .update(webhookDeliveries)
      .set({
        status: "delivered",
        attempts: row.attempts + 1,
        httpStatus,
        responseBody,
        lastError: null,
        nextRetryAt: null,
        lockedUntil: null,
      })
      .where(eq(webhookDeliveries.id, row.id));
    return;
  }

  const attempts = row.attempts + 1;
  const isTest = String(row.payload.event_id ?? "").startsWith("evt_test_");
  const nextRetryAt = isTest ? null : getNextRetryTime(attempts);
  console.warn(
    `[Webhook] ${row.event} delivery ${row.id} attempt ${attempts} failed: ${error}` +
      (nextRetryAt ? "" : ", giving up"),
  );
  await db
    .update(webhookDeliveries)
    .set({
      status: "failed",
      attempts,
      httpStatus,
      responseBody,
      lastError: error,
      nextRetryAt,
      lockedUntil: null,
    })
    .where(and(eq(webhookDeliveries.id, row.id), ne(webhookDeliveries.status, "delivered")));
}

const inFlight = new Set<Promise<void>>();
let timer: ReturnType<typeof setInterval> | null = null;
let claiming = false;

/** Starts every delivery that is due and has a free place. Does not wait for them. */
export async function sendDueWebhooks(): Promise<void> {
  if (claiming || inFlight.size >= MAX_IN_FLIGHT) return;
  claiming = true;
  try {
    for (const row of await claimDue(MAX_IN_FLIGHT - inFlight.size)) {
      const sending: Promise<void> = deliver(row)
        // The lock runs out and the row is sent again.
        .catch((err) => console.error(`[Webhook] Delivery ${row.id} not recorded:`, err))
        .finally(() => {
          inFlight.delete(sending);
          // The place is free: do not wait for the next tick.
          if (timer) void sendDueWebhooks();
        });
      inFlight.add(sending);
    }
  } catch (err) {
    console.error("[Webhook] Could not read due deliveries:", err);
  } finally {
    claiming = false;
  }
}

/** An endpoint that is switched off must not get days-old events when it returns. */
export async function giveUpOnInactiveEndpoints(): Promise<void> {
  await db
    .update(webhookDeliveries)
    .set({ status: "failed", nextRetryAt: null, lastError: "endpoint_switched_off" })
    .where(
      and(
        or(eq(webhookDeliveries.status, "pending"), eq(webhookDeliveries.status, "failed")),
        sql`${webhookDeliveries.nextRetryAt} <= now()`,
        sql`${webhookDeliveries.createdAt} < now() - ${GIVE_UP_AFTER}::interval`,
        sql`NOT EXISTS (SELECT 1 FROM ${webhooks} WHERE ${webhooks.id} = ${webhookDeliveries.webhookId} AND ${webhooks.isActive})`,
      ),
    );
}

let ticks = 0;

export function startWebhookSender(): void {
  if (timer) return;
  timer = setInterval(() => {
    void sendDueWebhooks();
    if (ticks++ % 3600 === 0) {
      giveUpOnInactiveEndpoints().catch((err) =>
        console.error("[Webhook] Clean-up failed:", err),
      );
    }
  }, TICK_MS);
  console.log("[Webhook] Sender started");
}

/** Takes no new work and waits for what is being sent. */
export async function stopWebhookSender(): Promise<void> {
  if (timer) clearInterval(timer);
  timer = null;
  while (inFlight.size > 0) await Promise.allSettled(inFlight);
}

/** For callers that are not inside a transaction. Prefer `enqueueWebhook`. */
export async function dispatchWebhooks(
  organizationId: string,
  event: string,
  data: Record<string, unknown>,
  livemode: boolean,
): Promise<void> {
  await enqueueWebhook(db, { organizationId, event, data, livemode });
}

/**
 * Operator alerts were webhooks any team could subscribe to. They now go to the
 * operator only.
 */
export { alertOperator as dispatchSystemWebhook } from "./operator-alert";

// Until index.ts starts the sender itself.
export async function retryFailedWebhooks(): Promise<void> {
  startWebhookSender();
}
