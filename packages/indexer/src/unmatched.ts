import { createDb } from "@paylix/db/client";
import { type UnmatchedEvent, unmatchedEvents } from "@paylix/db/schema";
import { and, asc, eq, lte, sql } from "drizzle-orm";
import { config } from "./config";
import { errorText } from "./error-text";
import { type ChainEvent, isEventType, reviveArgs, storeArgs } from "./events";
import { handleEvent, type Outcome } from "./handlers";
import { shouldWarn, summarizeRetryPass } from "./unmatched-metrics";
import { dispatchSystemWebhook } from "./webhook-dispatch";

const db = createDb(config.databaseUrl);

const FIRST_RETRY_MS = 30_000;
const LONGEST_RETRY_MS = 12 * 60 * 60_000;
/** With the waits below, about a week. */
export const MAX_UNMATCHED_ATTEMPTS = 24;
const BATCH = 50;

/** 30 s, 1 min, 2 min, ... up to 12 hours. */
export function retryDelayMs(attempt: number): number {
  return Math.min(FIRST_RETRY_MS * 2 ** (attempt - 1), LONGEST_RETRY_MS);
}

type Kept = Exclude<Outcome, { done: true }>;

/** An event that could not be applied, whether the handler said so or threw. */
async function apply(event: ChainEvent): Promise<Outcome> {
  try {
    return await handleEvent(event);
  } catch (err) {
    const reason = errorText(err);
    console.error(`[Handler] ${event.type} ${event.txHash} failed: ${reason}`);
    return { done: false, reason };
  }
}

/**
 * Applies an event, or keeps it for another try. Throws only when it could not
 * be kept either; the listener must then read the block again.
 */
export async function applyOrKeep(event: ChainEvent): Promise<Outcome> {
  const outcome = await apply(event);
  if (!outcome.done) await keep(event, outcome);
  return outcome;
}

async function keep(event: ChainEvent, outcome: Kept): Promise<void> {
  const [row] = await db
    .insert(unmatchedEvents)
    .values({
      eventType: event.type,
      txHash: event.txHash,
      blockNumber: event.blockNumber === null ? null : Number(event.blockNumber),
      logIndex: event.logIndex,
      networkKey: event.networkKey,
      organizationId: outcome.organizationId,
      reason: outcome.reason,
      payload: {
        ...storeArgs(event),
        _ctx: {
          networkKey: event.networkKey,
          livemode: event.livemode,
          contract: event.contract,
        },
      },
      livemode: event.livemode,
      nextAttemptAt: new Date(Date.now() + retryDelayMs(1)),
    })
    // Read again, or found by the other indexer.
    .onConflictDoNothing()
    .returning({ id: unmatchedEvents.id });
  if (row) {
    console.warn(`[Handler] Kept ${event.type} ${event.txHash}: ${outcome.reason}`);
  }
}

/** Rows written by older versions name both contracts instead of the sender. */
interface StoredContext {
  networkKey: string;
  livemode: boolean;
  contract?: `0x${string}`;
  paymentVault?: `0x${string}`;
  subscriptionManager?: `0x${string}`;
}

export function reviveEvent(row: UnmatchedEvent): ChainEvent | null {
  const { _ctx, ...args } = row.payload as Record<string, unknown> & { _ctx?: StoredContext };
  const type = row.eventType;
  const contract =
    _ctx?.contract ??
    (type === "PaymentReceived" ? _ctx?.paymentVault : _ctx?.subscriptionManager);
  if (!_ctx || !contract || !isEventType(type)) return null;
  return {
    type,
    args: reviveArgs(args),
    networkKey: _ctx.networkKey,
    livemode: _ctx.livemode,
    contract,
    txHash: row.txHash,
    blockNumber: row.blockNumber === null ? null : BigInt(row.blockNumber),
    logIndex: row.logIndex,
  } as ChainEvent;
}

/**
 * Tries kept events again, oldest first, and gives up on those that cannot be
 * matched. Giving up is always reported: it is money without an order.
 */
export async function retryUnmatchedEvents(): Promise<void> {
  const due = and(
    eq(unmatchedEvents.status, "pending"),
    lte(unmatchedEvents.nextAttemptAt, sql`now()`),
  );
  const rows = await db
    .select()
    .from(unmatchedEvents)
    .where(due)
    .orderBy(asc(unmatchedEvents.createdAt))
    .limit(BATCH);
  if (rows.length === 0) return;

  const results: Array<{ createdAt: Date; matched: boolean }> = [];
  const abandoned: UnmatchedEvent[] = [];

  for (const row of rows) {
    const attempts = row.attempts + 1;
    // Taken by moving the next try, in one statement, so a second indexer
    // leaves it alone and a crash only delays it.
    const [claimed] = await db
      .update(unmatchedEvents)
      .set({ attempts, nextAttemptAt: new Date(Date.now() + retryDelayMs(attempts + 1)) })
      .where(and(eq(unmatchedEvents.id, row.id), eq(unmatchedEvents.attempts, row.attempts), due))
      .returning({ id: unmatchedEvents.id });
    if (!claimed) continue;

    const event = reviveEvent(row);
    const outcome: Outcome = event
      ? await apply(event)
      : { done: false, reason: "The stored event is incomplete", final: true };
    results.push({ createdAt: row.createdAt, matched: outcome.done });

    if (outcome.done) {
      await db.delete(unmatchedEvents).where(eq(unmatchedEvents.id, row.id));
      continue;
    }
    const givenUp = outcome.final === true || attempts >= MAX_UNMATCHED_ATTEMPTS;
    const [kept] = await db
      .update(unmatchedEvents)
      .set({
        reason: outcome.reason,
        organizationId: outcome.organizationId ?? row.organizationId,
        status: givenUp ? "abandoned" : "pending",
      })
      .where(eq(unmatchedEvents.id, row.id))
      .returning();
    if (givenUp && kept) abandoned.push(kept);
  }

  if (abandoned.length > 0) await reportAbandoned(abandoned);

  const [{ pending }] = await db
    .select({ pending: sql<number>`cast(count(*) as int)` })
    .from(unmatchedEvents)
    .where(eq(unmatchedEvents.status, "pending"));
  const summary = summarizeRetryPass({
    queueDepthBefore: pending,
    retriedRows: results,
    nowMs: Date.now(),
  });
  console.log(JSON.stringify(summary));
  if (shouldWarn(summary)) {
    console.warn("[Unmatched Retry] Events are waiting longer than they should");
  }
}

/** One message per sweep: anyone can cause such events, and cheaply on a test chain. */
async function reportAbandoned(rows: UnmatchedEvent[]): Promise<void> {
  for (const row of rows) {
    console.error(
      `[Unmatched Retry] Gave up on ${row.eventType} ${row.txHash} on ${row.networkKey}: ${row.reason}`,
    );
  }
  try {
    await dispatchSystemWebhook("system.unmatched_event_abandoned", {
      count: rows.length,
      events: rows.slice(0, 10).map((row) => ({
        id: row.id,
        organizationId: row.organizationId,
        networkKey: row.networkKey,
        livemode: row.livemode,
        eventType: row.eventType,
        txHash: row.txHash,
        blockNumber: row.blockNumber,
        reason: row.reason,
        attempts: row.attempts,
      })),
    });
  } catch (err) {
    console.error("[Unmatched Retry] The alert was not sent:", errorText(err));
  }
}
