import { eq, sql } from "drizzle-orm";
import type { Database } from "./client";
import { systemStatus } from "./schema";

/** One place in the queue per process, so waiting never eats the pool. */
const queues = new Map<string, Promise<unknown>>();

/**
 * How long our own record of the last nonce beats the node's. Behind a load
 * balancer one node can still miss what another one just accepted.
 */
const TRUST_OWN_NONCE_MS = 30_000;

/** Throw it from `send` when the node says the nonce is taken: the next one is tried. */
export class NonceTakenError extends Error {}

const MAX_NONCE_TRIES = 5;

/**
 * Hands out the nonces of one sending wallet on one chain, one at a time
 * across every process that shares this database.
 *
 * `send` gets the nonce, signs and broadcasts, and returns as soon as the node
 * took the transaction; never wait for a receipt in it. If it throws, the
 * nonce counts as unused. An error can also come from the database after the
 * broadcast, so note in `send` itself what was sent.
 */
export async function withRelayerNonce<T>(
  db: Pick<Database, "transaction">,
  wallet: { chainId: number; address: string },
  pendingCount: () => Promise<number>,
  send: (nonce: number) => Promise<T>,
): Promise<T> {
  const key = `relayer_nonce:${wallet.chainId}:${wallet.address.toLowerCase()}`;

  const run = async () =>
    db.transaction(async (tx) => {
      // Nobody may hang behind a stuck process for ever.
      await tx.execute(sql`set local lock_timeout = '20s'`);
      await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${key}, 0))`);

      const [[last], pending] = await Promise.all([
        tx.select().from(systemStatus).where(eq(systemStatus.key, key)),
        pendingCount(),
      ]);
      const recent = last && Date.now() - last.updatedAt.getTime() < TRUST_OWN_NONCE_MS;
      let nonce = Math.max(pending, recent ? Number(last.value) + 1 : 0);

      let result: T;
      for (let tries = 1; ; tries++) {
        try {
          result = await send(nonce);
          break;
        } catch (err) {
          if (!(err instanceof NonceTakenError) || tries === MAX_NONCE_TRIES) throw err;
          nonce++;
        }
      }

      const row = { value: String(nonce), updatedAt: new Date() };
      await tx
        .insert(systemStatus)
        .values({ key, ...row })
        .onConflictDoUpdate({ target: systemStatus.key, set: row });
      return result;
    });

  const before = queues.get(key) ?? Promise.resolve();
  const mine = before.then(run, run);
  queues.set(key, mine);
  try {
    return await mine;
  } finally {
    if (queues.get(key) === mine) queues.delete(key);
  }
}
