import { createDb } from "@paylix/db/client";
import { type UnmatchedEvent, unmatchedEvents } from "@paylix/db/schema";
import { and, asc, desc, eq, inArray, isNull, lte, or, type SQL, sql } from "drizzle-orm";
import { config } from "./config";
import { errorText } from "./error-text";
import { type ChainEvent, isEventType, reviveArgs, storeArgs } from "./events";
import { handleEvent, type Outcome } from "./handlers";
import { alertOperator } from "./operator-alert";
import { shouldWarn, summarizeRetryPass } from "./unmatched-metrics";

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
  if (outcome.done) await forget(event);
  else await keep(event, outcome);
  return outcome;
}

/** Once settled, by a re-scan for example, it is no longer without an order. */
async function forget(event: ChainEvent): Promise<void> {
  await db
    .delete(unmatchedEvents)
    .where(
      and(
        eq(unmatchedEvents.txHash, event.txHash),
        eq(unmatchedEvents.eventType, event.type),
        event.logIndex === null
          ? isNull(unmatchedEvents.logIndex)
          : or(isNull(unmatchedEvents.logIndex), eq(unmatchedEvents.logIndex, event.logIndex)),
      ),
    );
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

type Results = Array<{ createdAt: Date; matched: boolean }>;

/**
 * Tries everything again that is due, live money first, and gives up on what
 * cannot be matched. Giving up is always reported: it is money without an order.
 */
export async function retryUnmatchedEvents(): Promise<void> {
  const results: Results = [];
  const lost: UnmatchedEvent[] = [];
  // What becomes due meanwhile waits for the next sweep, so this one ends.
  const due = and(
    eq(unmatchedEvents.status, "pending"),
    lte(unmatchedEvents.nextAttemptAt, new Date()),
  );
  for (;;) {
    const rows = await db
      .select()
      .from(unmatchedEvents)
      .where(due)
      .orderBy(desc(unmatchedEvents.livemode), asc(unmatchedEvents.createdAt))
      .limit(BATCH);
    for (const row of rows) await retry(row, due, results, lost);
    if (rows.length < BATCH) break;
  }
  if (lost.length > 0) await giveUp(lost);
  if (results.length === 0) return;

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

async function retry(
  row: UnmatchedEvent,
  due: SQL | undefined,
  results: Results,
  lost: UnmatchedEvent[],
): Promise<void> {
  const attempts = row.attempts + 1;
  // Taken by moving the next try, in one statement, so a second indexer
  // leaves it alone and a crash only delays it.
  const [claimed] = await db
    .update(unmatchedEvents)
    .set({ attempts, nextAttemptAt: new Date(Date.now() + retryDelayMs(attempts + 1)) })
    .where(and(eq(unmatchedEvents.id, row.id), eq(unmatchedEvents.attempts, row.attempts), due))
    .returning();
  if (!claimed) return;

  const event = reviveEvent(row);
  const outcome: Outcome = event
    ? await apply(event)
    : { done: false, reason: "The stored event is incomplete", final: true };
  results.push({ createdAt: row.createdAt, matched: outcome.done });

  const where = eq(unmatchedEvents.id, row.id);
  if (outcome.done) {
    await db.delete(unmatchedEvents).where(where);
    return;
  }
  const { reason } = outcome;
  const organizationId = outcome.organizationId ?? row.organizationId;
  await db.update(unmatchedEvents).set({ reason, organizationId }).where(where);
  if (outcome.final || attempts >= MAX_UNMATCHED_ATTEMPTS) {
    lost.push({ ...claimed, reason, organizationId });
  }
}

/**
 * One message per sweep: anyone can cause such events, and cheaply on a test
 * chain. The rows are given up only after the message is stored. When that
 * fails they are tried, and reported, again.
 */
async function giveUp(lost: UnmatchedEvent[]): Promise<void> {
  for (const row of lost) {
    console.error(
      `[Unmatched Retry] Gave up on ${row.eventType} ${row.txHash} on ${row.networkKey}: ${row.reason}`,
    );
  }
  await alertOperator("system.unmatched_event_abandoned", {
    count: lost.length,
    events: lost.slice(0, 10).map((row) => ({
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
  await db
    .update(unmatchedEvents)
    .set({ status: "abandoned" })
    .where(
      inArray(
        unmatchedEvents.id,
        lost.map(({ id }) => id),
      ),
    );
}
