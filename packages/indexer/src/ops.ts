/**
 * Commands for the operator, from packages/indexer:
 *
 *   pnpm ops stuck
 *   pnpm ops rescan --network base --from 100 --to 200
 *   pnpm ops rescan --network base --tx 0x...
 *   pnpm ops requeue <id> | --all
 *
 * rescan and requeue only show what they would do. Add --apply to do it.
 */
import { pathToFileURL } from "node:url";
import { parseArgs } from "node:util";
import type { Deployment } from "@paylix/config/deployments";
import { createDb } from "@paylix/db/client";
import { payments, systemStatus, unmatchedEvents } from "@paylix/db/schema";
import { and, asc, eq, like } from "drizzle-orm";
import type { PublicClient } from "viem";
import { config, deployments } from "./config";
import { closeGaps, listGaps } from "./cursor";
import { errorText } from "./error-text";
import { type ChainEvent, decodeLogs } from "./events";
import { confirmedHead, contractsOf, createChainClient, fetchEvents } from "./listener";
import { processWindow } from "./process-window";
import { applyOrKeep } from "./unmatched";

const db = createDb(config.databaseUrl);
const CHUNK = BigInt(process.env.BACKFILL_CHUNK_SIZE || 10);

const describe = (event: ChainEvent) =>
  `${event.type.padEnd(27)} block ${event.blockNumber} ${event.txHash} #${event.logIndex}`;

function printKept(row: typeof unmatchedEvents.$inferSelect) {
  console.log(
    `${row.id}  ${row.status}  ${row.networkKey ?? "?"}  ${row.eventType}  ${row.txHash}\n` +
      `    since ${row.createdAt.toISOString()}, ${row.attempts} tries: ${row.reason ?? "no reason stored"}`,
  );
}

export async function stuck(): Promise<void> {
  const chains = await db
    .select()
    .from(systemStatus)
    .where(like(systemStatus.key, "indexer\\_chain\\_%"));
  console.log("Networks:");
  for (const row of chains) {
    const age = Math.round((Date.now() - row.updatedAt.getTime()) / 1000);
    console.log(`  ${row.key.slice("indexer_chain_".length)} (${age} s ago): ${row.value}`);
  }
  if (chains.length === 0) console.log("  none reported yet");

  const gaps = await listGaps();
  console.log(`\nBlock ranges never read: ${gaps.length}`);
  for (const gap of gaps) {
    console.log(`  rescan --network ${gap.networkKey} --from ${gap.from} --to ${gap.to} --apply`);
  }

  const kept = await db.select().from(unmatchedEvents).orderBy(asc(unmatchedEvents.createdAt));
  console.log(`\nEvents without an order: ${kept.length}`);
  kept.forEach(printKept);
}

/** Puts given-up or waiting events back at the front of the queue. */
export async function requeue(id: string | "all", apply: boolean): Promise<number> {
  const which = id === "all" ? eq(unmatchedEvents.status, "abandoned") : eq(unmatchedEvents.id, id);
  const rows = await db.select().from(unmatchedEvents).where(which);
  rows.forEach(printKept);
  if (apply) {
    await db
      .update(unmatchedEvents)
      .set({ status: "pending", attempts: 0, nextAttemptAt: new Date() })
      .where(which);
  }
  return rows.length;
}

/** Applies events, or only says which of them are missing. Repeating one changes nothing. */
export async function applyEvents(events: ChainEvent[], apply: boolean): Promise<void> {
  for (const event of events) {
    if (apply) {
      const outcome = await applyOrKeep(event);
      console.log(`  ${describe(event)}: ${outcome.done ? "done" : `kept, ${outcome.reason}`}`);
      continue;
    }
    const [payment] = await db
      .select({ id: payments.id })
      .from(payments)
      .where(and(eq(payments.chain, event.networkKey), eq(payments.txHash, event.txHash)))
      .limit(1);
    const [kept] = await db
      .select({ status: unmatchedEvents.status })
      .from(unmatchedEvents)
      .where(eq(unmatchedEvents.txHash, event.txHash))
      .limit(1);
    const known = payment ? "payment recorded" : kept ? `kept (${kept.status})` : "NOT RECORDED";
    const pays = "amount" in event.args;
    console.log(`  ${describe(event)}: ${pays || kept ? known : "would be applied again"}`);
  }
}

async function rescanTx(
  client: PublicClient,
  deployment: Deployment,
  hash: `0x${string}`,
  apply: boolean,
): Promise<void> {
  const [receipt, head] = await Promise.all([
    client.getTransactionReceipt({ hash }),
    confirmedHead(client, deployment),
  ]);
  if (receipt.blockNumber > head) throw new Error("This transaction is not confirmed yet");
  const ours = contractsOf(deployment).map((address) => address.toLowerCase());
  const logs = receipt.logs.filter((log) => ours.includes(log.address.toLowerCase()));
  const events = decodeLogs(logs, deployment);
  if (events.length === 0) console.log("No Paylix event in this transaction.");
  await applyEvents(events, apply);
}

async function rescanRange(
  client: PublicClient,
  deployment: Deployment,
  from: bigint,
  to: bigint,
  apply: boolean,
): Promise<void> {
  if (from > to) throw new Error("--from is after --to");
  const head = await confirmedHead(client, deployment);
  if (to > head) throw new Error(`Block ${to} is not confirmed yet, the last one is ${head}`);
  const { events, aborted, lastProcessed } = await processWindow<ChainEvent>(
    {
      key: deployment.networkKey,
      chunkSize: CHUNK,
      delayMs: 0,
      isStopped: () => false,
      getEvents: (start, end) => fetchEvents(client, deployment, start, end),
      apply: (event) => applyEvents([event], apply),
      describe,
      setLastBlock: async () => {},
    },
    from,
    to,
  );
  if (aborted) throw new Error(`Stopped after block ${lastProcessed}, run it again from there`);
  if (apply) await closeGaps(deployment.networkKey, from, to);
  console.log(`${events} event(s) in blocks ${from} to ${to}.`);
}

const USAGE = `Usage:
  stuck
  rescan --network <key> --from <block> --to <block> [--apply]
  rescan --network <key> --tx <hash> [--apply]
  requeue <id> | --all [--apply]`;

export async function main(argv: string[]): Promise<void> {
  const { values, positionals } = parseArgs({
    args: argv,
    allowPositionals: true,
    options: {
      network: { type: "string" },
      from: { type: "string" },
      to: { type: "string" },
      tx: { type: "string" },
      all: { type: "boolean", default: false },
      apply: { type: "boolean", default: false },
    },
  });
  const [command, id] = positionals;
  const { apply } = values;

  if (command === "stuck") return stuck();
  if (command === "requeue" && (id || values.all)) {
    const count = await requeue(values.all ? "all" : id, apply);
    console.log(`${count} event(s)${apply ? " will be tried again within a minute" : ""}.`);
  } else if (command === "rescan" && (values.tx || (values.from && values.to))) {
    const deployment = deployments.find((d) => d.networkKey === values.network);
    if (!deployment) {
      throw new Error(`--network must be one of ${deployments.map((d) => d.networkKey).join(", ")}`);
    }
    const client = createChainClient(deployment);
    if (values.tx) await rescanTx(client, deployment, values.tx as `0x${string}`, apply);
    else await rescanRange(client, deployment, BigInt(values.from!), BigInt(values.to!), apply);
  } else {
    throw new Error(USAGE);
  }
  if (!apply) console.log("Nothing was changed. Add --apply to do it.");
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main(process.argv.slice(2))
    // Audit rows are written beside the event; give them a moment.
    .then(() => new Promise((resolve) => setTimeout(resolve, 1_000)))
    .catch((err) => {
      console.error(errorText(err));
      process.exitCode = 1;
    })
    // Not process.exit(): on Windows Node dies with a wrong exit code when
    // connections are still closing. Without the database it ends by itself.
    .finally(() => db.$client.end());
}
