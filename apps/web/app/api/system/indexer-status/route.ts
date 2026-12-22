import { systemStatus } from "@paylix/db/schema";
import { eq, like, or } from "drizzle-orm";
import { NextResponse } from "next/server";
import { db } from "@/lib/db";

const CHAIN = "indexer_chain_";
const STALE_AFTER_SECONDS = 120;

/** What the indexer last wrote about itself, or about one network. */
function report(row: { value: string | null; updatedAt: Date } | undefined, value: unknown) {
  if (!row) return { online: false, ready: false, status: "offline" as const, lastSeen: null };
  const ageSeconds = (Date.now() - row.updatedAt.getTime()) / 1000;
  const alive = ageSeconds < STALE_AFTER_SECONDS;
  const ready = value === "ok";
  return {
    online: alive && ready,
    ready,
    // "starting" also covers a network whose RPC does not answer right now.
    status: !alive ? ("offline" as const) : ready ? ("online" as const) : ("starting" as const),
    lastSeen: row.updatedAt.toISOString(),
    ageSeconds: Math.floor(ageSeconds),
  };
}

function chainStatus(value: string | null): unknown {
  try {
    return JSON.parse(value ?? "null")?.status;
  } catch {
    return null;
  }
}

/** `?network=<key>` answers for that network only. */
export async function GET(request: Request) {
  const network = new URL(request.url).searchParams.get("network");
  const rows = await db
    .select()
    .from(systemStatus)
    .where(or(eq(systemStatus.key, "indexer_heartbeat"), like(systemStatus.key, "indexer\\_chain\\_%")));

  const networks = Object.fromEntries(
    rows
      .filter((row) => row.key.startsWith(CHAIN))
      .map((row) => [row.key.slice(CHAIN.length), report(row, chainStatus(row.value))]),
  );
  const heartbeat = rows.find((row) => row.key === "indexer_heartbeat");
  const whole = report(heartbeat, heartbeat?.value);
  const asked = network === null ? whole : (networks[network] ?? report(undefined, null));
  return NextResponse.json({ ...asked, networks });
}
