import { getDeployments } from "@paylix/config/deployments";
import { systemStatus } from "@paylix/db/schema";
import { eq, like, or } from "drizzle-orm";
import { NextResponse } from "next/server";
import { db } from "@/lib/db";

export const dynamic = "force-dynamic";

const CHAIN = "indexer_chain_";
const STALE_AFTER_MS = 120_000;
const DATABASE_TIMEOUT_MS = 5_000;
/** One query answers everybody who asks within this time. */
const REUSE_MS = 3_000;
/** After this a query that never answers no longer holds back the next one. */
const GIVE_UP_MS = 60_000;

/** Is this network read up to its head, on contracts checkouts work with, and are subscriptions charged? */
function chainIsFine(value: string | null): boolean {
  try {
    const chain = JSON.parse(value ?? "null");
    return chain?.status === "ok" && chain.contractVersion === "2" && !chain.chargingStopped;
  } catch {
    return false;
  }
}

const readStatus = () =>
  db
    .select()
    .from(systemStatus)
    .where(or(eq(systemStatus.key, "indexer_heartbeat"), like(systemStatus.key, "indexer\\_chain\\_%")));

type Rows = Awaited<ReturnType<typeof readStatus>> | null;
let shared: { rows: Promise<Rows>; startedAt: number; doneAt?: number } | undefined;

/** Anybody may ask, and must not be able to fill the connection pool with it. */
function sharedStatus(): Promise<Rows> {
  const age = shared && Date.now() - (shared.doneAt ?? shared.startedAt);
  if (!shared || age === undefined || age > (shared.doneAt ? REUSE_MS : GIVE_UP_MS)) {
    const mine: NonNullable<typeof shared> = {
      startedAt: Date.now(),
      rows: readStatus()
        .catch(() => null)
        .finally(() => {
          mine.doneAt = Date.now();
        }),
    };
    shared = mine;
  }
  return shared.rows;
}

/**
 * For uptime monitors: 200 when all is well, otherwise 503. Anybody can read
 * it, so it says what fails but never why; that is in the logs.
 */
export async function GET() {
  const word = (fine: boolean) => (fine ? "ok" : "failing");
  let timer: NodeJS.Timeout | undefined;
  const rows = await Promise.race([
    sharedStatus(),
    new Promise<null>((resolve) => {
      timer = setTimeout(resolve, DATABASE_TIMEOUT_MS, null);
    }),
  ]);
  clearTimeout(timer);

  const fresh = (rows ?? []).filter((row) => Date.now() - row.updatedAt.getTime() < STALE_AFTER_MS);
  const indexer = fresh.some((row) => row.key === "indexer_heartbeat");
  // The configured networks, not the rows: one that was switched off leaves its row behind.
  const networks = getDeployments().map(({ networkKey }) => {
    const row = fresh.find((r) => r.key === CHAIN + networkKey);
    return [networkKey, row !== undefined && chainIsFine(row.value)] as const;
  });

  const fine = rows !== null && indexer && networks.every(([, ok]) => ok);
  return NextResponse.json(
    {
      status: word(fine),
      database: word(rows !== null),
      indexer: word(indexer),
      networks: Object.fromEntries(networks.map(([key, ok]) => [key, word(ok)])),
    },
    { status: fine ? 200 : 503, headers: { "cache-control": "no-store" } },
  );
}
