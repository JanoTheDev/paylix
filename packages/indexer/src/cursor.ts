import { createDb } from "@paylix/db/client";
import { systemStatus } from "@paylix/db/schema";
import { eq, like, lt, sql } from "drizzle-orm";
import { config } from "./config";

const db = createDb(config.databaseUrl);

const cursorKey = (networkKey: string) => `cursor_${networkKey}`;

/**
 * The last block of this network whose events are all accounted for, or null on
 * a first start.
 *
 * Older versions kept one position per event. The one furthest behind counts:
 * reading a block twice is harmless, leaving one out is not.
 */
export async function getLastBlock(networkKey: string): Promise<bigint | null> {
  const [row] = await db
    .select({ value: systemStatus.value })
    .from(systemStatus)
    .where(eq(systemStatus.key, cursorKey(networkKey)));
  if (row?.value) return BigInt(row.value);

  const older = await db
    .select({ value: systemStatus.value })
    .from(systemStatus)
    .where(like(systemStatus.key, `cursor\\_${networkKey}\\_%`));
  const blocks = older.flatMap(({ value }) => (value ? [BigInt(value)] : []));
  return blocks.length > 0 ? blocks.reduce((a, b) => (a < b ? a : b)) : null;
}

/** Never moves back: a node that lags must not undo what was read. */
export async function setLastBlock(networkKey: string, block: bigint): Promise<void> {
  const value = block.toString();
  await db
    .insert(systemStatus)
    .values({ key: cursorKey(networkKey), value })
    .onConflictDoUpdate({
      target: systemStatus.key,
      set: { value, updatedAt: new Date() },
      setWhere: lt(sql`${systemStatus.value}::numeric`, sql`${value}::numeric`),
    });
}

/** Block ranges that older versions left out after a long stop. */
export interface Gap {
  key: string;
  networkKey: string;
  from: bigint;
  to: bigint;
}

export async function listGaps(): Promise<Gap[]> {
  const rows = await db
    .select()
    .from(systemStatus)
    .where(like(systemStatus.key, "backfill\\_gap\\_%"));
  return rows.flatMap(({ key, value }) => {
    const networkKey = /^backfill_gap_(.+?)_(?:live|test)_/.exec(key)?.[1];
    if (!networkKey || !value) return [];
    return value.split(",").flatMap((entry) => {
      const range = /^(\d+)-(\d+)@/.exec(entry);
      return range ? [{ key, networkKey, from: BigInt(range[1]), to: BigInt(range[2]) }] : [];
    });
  });
}

/** Forgets the gaps that a re-scan of `from` to `to` has closed. */
export async function closeGaps(networkKey: string, from: bigint, to: bigint): Promise<void> {
  const gaps = (await listGaps()).filter((gap) => gap.networkKey === networkKey);
  for (const key of new Set(gaps.map((gap) => gap.key))) {
    const mine = gaps.filter((gap) => gap.key === key);
    const open = mine.filter((gap) => gap.from < from || gap.to > to);
    if (open.length === mine.length) continue;
    const where = eq(systemStatus.key, key);
    if (open.length === 0) await db.delete(systemStatus).where(where);
    else {
      const value = open
        .map((gap) => `${gap.from}-${gap.to}@${new Date().toISOString()}`)
        .join(",");
      await db.update(systemStatus).set({ value, updatedAt: new Date() }).where(where);
    }
  }
}
