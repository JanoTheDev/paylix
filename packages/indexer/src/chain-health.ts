import type { Database } from "@paylix/db/client";
import { systemStatus } from "@paylix/db/schema";
import type { ChainHealth, ChainStatus } from "./listener";

/** The state of the whole process: that of its worst network. */
export function worstStatus(chains: Array<{ status: ChainStatus }>): ChainStatus {
  if (chains.some((chain) => chain.status === "degraded")) return "degraded";
  return chains.length > 0 && chains.every((chain) => chain.status === "ok") ? "ok" : "starting";
}

/** Writes `indexer_heartbeat` and one `indexer_chain_<network>` row per network. */
export async function writeHeartbeat(
  db: Database,
  chains: ChainHealth[],
  /** Why renewals stand still, by "<network> <contract>". */
  chargingStopped: Record<string, string>,
): Promise<void> {
  const rows = [
    { key: "indexer_heartbeat", value: worstStatus(chains) as string },
    ...chains.map((chain) => ({
      key: `indexer_chain_${chain.networkKey}`,
      value: JSON.stringify({
        ...chain,
        chargingStopped:
          Object.entries(chargingStopped).find(([key]) =>
            key.startsWith(`${chain.networkKey} `),
          )?.[1] ?? null,
      }),
    })),
  ];
  for (const { key, value } of rows) {
    await db
      .insert(systemStatus)
      .values({ key, value })
      .onConflictDoUpdate({ target: systemStatus.key, set: { value, updatedAt: new Date() } });
  }
}
