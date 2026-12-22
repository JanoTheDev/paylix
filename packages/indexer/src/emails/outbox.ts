import type { ReactElement } from "react";
import { createDb, type Database } from "@paylix/db/client";
import { emailOutbox, type EmailOutbox, type NewEmailOutbox } from "@paylix/db/schema";
import { sendMail } from "@paylix/mailer";
import { and, eq, inArray, isNotNull, sql } from "drizzle-orm";
import { config } from "../config";

/**
 * Every mail is a row first, written with the change it reports where the
 * caller has a transaction. A crash or a mail server that is down for an hour
 * loses nothing, and the unique key stops a second copy.
 */

const db = createDb(config.databaseUrl);

const TICK_MS = 5_000;
const BATCH = 5;
// sendMail gives up after one minute.
const LOCK_SECONDS = 120;
const RETRY_DELAYS_SECONDS = [60, 300, 1_800, 7_200, 21_600, 43_200];

export async function enqueueEmail(
  tx: Pick<Database, "insert">,
  mail: Pick<NewEmailOutbox, "kind" | "dedupeKey" | "organizationId" | "recipient" | "data">,
): Promise<void> {
  await tx.insert(emailOutbox).values(mail).onConflictDoNothing({ target: emailOutbox.dedupeKey });
}

export interface OutgoingMail {
  to: string;
  subject: string;
  body: ReactElement;
  replyTo?: string | null;
  /** Adds the header that gives mail programs an unsubscribe button. */
  unsubscribeUrl?: string | null;
}

export type Prepared =
  | {
      mail: OutgoingMail;
      /** Other waiting rows this one mail answers too. */
      covers?: string[];
    }
  | { skip: string }
  /** Not now: another row speaks for it, or its team was written to just before. */
  | { waitUntil: Date };

export type Outcome = { status: "sent" } | { status: "skipped" | "failed"; reason: string };

export interface EmailKind {
  prepare(row: EmailOutbox): Promise<Prepared>;
  /** Runs in the transaction that closes the row, once the outcome is final. */
  settled?(tx: Database, row: EmailOutbox, outcome: Outcome): Promise<void>;
}

const kinds = new Map<string, EmailKind>();
export function registerEmailKind(kind: string, handler: EmailKind): void {
  kinds.set(kind, handler);
}

const EMAIL_RE = /^[^\s@,;<>"]+@[^\s@,;<>"]+\.[^\s@,;<>"]+$/;

async function claim(): Promise<EmailOutbox[]> {
  // Another sender that waits for the same row reads it again afterwards and
  // finds it locked.
  return db
    .update(emailOutbox)
    .set({ lockedUntil: sql`now() + make_interval(secs => ${LOCK_SECONDS})` })
    .where(
      and(
        sql`${emailOutbox.nextAttemptAt} <= now()`,
        sql`(${emailOutbox.lockedUntil} IS NULL OR ${emailOutbox.lockedUntil} <= now())`,
        sql`${emailOutbox.id} IN (
          SELECT id FROM email_outbox
          WHERE next_attempt_at <= now() AND (locked_until IS NULL OR locked_until <= now())
          ORDER BY next_attempt_at LIMIT ${BATCH})`,
      ),
    )
    .returning();
}

async function finish(row: EmailOutbox, outcome: Outcome, covers: string[] = []): Promise<void> {
  await db.transaction(async (tx) => {
    await tx
      .update(emailOutbox)
      .set({
        attempts: row.attempts + 1,
        nextAttemptAt: null,
        lockedUntil: null,
        sentAt: outcome.status === "sent" ? new Date() : null,
        lastError: outcome.status === "sent" ? null : outcome.reason.slice(0, 500),
      })
      .where(inArray(emailOutbox.id, [row.id, ...covers]));
    await kinds.get(row.kind)?.settled?.(tx as unknown as Database, row, outcome);
  });
}

async function send(row: EmailOutbox): Promise<void> {
  const kind = kinds.get(row.kind);
  if (!kind) return finish(row, { status: "failed", reason: `unknown kind ${row.kind}` });

  let error: string;
  try {
    const prepared = await kind.prepare(row);
    if ("skip" in prepared) return finish(row, { status: "skipped", reason: prepared.skip });
    if ("waitUntil" in prepared) {
      await db
        .update(emailOutbox)
        .set({ nextAttemptAt: prepared.waitUntil, lockedUntil: null })
        // The other row may have closed this one by now.
        .where(and(eq(emailOutbox.id, row.id), isNotNull(emailOutbox.nextAttemptAt)));
      return;
    }
    const { mail, covers } = prepared;
    if (!EMAIL_RE.test(mail.to)) {
      return finish(row, { status: "failed", reason: "not a valid mail address" });
    }
    const result = await sendMail({
      to: mail.to,
      // Always the operator's own address. Mail servers refuse others, and a
      // merchant could otherwise send as anybody.
      from: config.defaultFromEmail,
      replyTo: mail.replyTo && EMAIL_RE.test(mail.replyTo) ? mail.replyTo : undefined,
      subject: mail.subject,
      react: mail.body,
      headers: mail.unsubscribeUrl
        ? {
            "List-Unsubscribe": `<${mail.unsubscribeUrl}>`,
            "List-Unsubscribe-Post": "List-Unsubscribe=One-Click",
          }
        : undefined,
    });
    if (result.ok) return finish(row, { status: "sent" }, covers);
    if (result.notConfigured) {
      return finish(row, { status: "skipped", reason: "no mail server is set up" }, covers);
    }
    error = result.error ?? "unknown";
  } catch (err) {
    // Database errors carry the query, which has no place in this column.
    console.error(`[Mail] ${row.kind} ${row.id} could not be prepared:`, err);
    error = "could not be prepared, see the log";
  }

  const delay = RETRY_DELAYS_SECONDS[row.attempts];
  console.warn(
    `[Mail] ${row.kind} ${row.id} attempt ${row.attempts + 1} failed: ${error}` +
      (delay ? "" : ", giving up"),
  );
  if (!delay) return finish(row, { status: "failed", reason: error });
  await db
    .update(emailOutbox)
    .set({
      attempts: row.attempts + 1,
      nextAttemptAt: new Date(Date.now() + delay * 1000),
      lockedUntil: null,
      lastError: error.slice(0, 500),
    })
    .where(eq(emailOutbox.id, row.id));
}

/** Sends everything that is due, a few at a time. */
export async function sendDueEmails(): Promise<void> {
  for (;;) {
    const rows = await claim();
    if (rows.length === 0) return;
    await Promise.all(
      rows.map((row) =>
        // The lock runs out and the row is tried again.
        send(row).catch((err) => console.error(`[Mail] ${row.id} not recorded:`, err)),
      ),
    );
  }
}

/** Sent mails are only kept to recognise a second copy. */
async function forgetOldEmails(): Promise<void> {
  await db.execute(
    sql`DELETE FROM email_outbox WHERE next_attempt_at IS NULL AND created_at < now() - interval '30 days'`,
  );
}

let timer: ReturnType<typeof setInterval> | null = null;
let running: Promise<void> | null = null;
let ticks = 0;

/** `collect` finds what happened since the last look and writes rows for it. Runs once a minute. */
export function startSender(collect: () => Promise<void>): void {
  if (timer) return;
  timer = setInterval(() => {
    if (running) return;
    running = (async () => {
      const tick = ticks++;
      if (tick % 12 === 0) await collect();
      await sendDueEmails();
      if (tick % 720 === 0) await forgetOldEmails();
    })()
      .catch((err) => console.error("[Mail] Sender failed:", err))
      .finally(() => {
        running = null;
      });
  }, TICK_MS);
  console.log("[Mail] Sender started");
}

export async function stopSender(): Promise<void> {
  if (timer) clearInterval(timer);
  timer = null;
  await running;
}
