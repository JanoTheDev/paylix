import { createDb } from "@paylix/db/client";
import { subscriptions, systemStatus, unmatchedEvents, webhookDeliveries } from "@paylix/db/schema";
import { and, eq, gte, inArray, lt, or, sql } from "drizzle-orm";
import { createPublicClient, formatEther, http, parseEther } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { getKeeperProblems } from "./billing";
import { config, deployments } from "./config";
import { alertOperator } from "./operator-alert";

const CHECK_INTERVAL_MS = 5 * 60 * 1000;
const MINUTE_MS = 60 * 1000;
const HOUR_MS = 60 * MINUTE_MS;

/** Enough for some dozens of transactions, in the coin the network charges. */
const LOW_BALANCE: Record<string, bigint> = {
  POL: parseEther("0.5"),
  AVAX: parseEther("0.05"),
  BNB: parseEther("0.005"),
};
const LOW_BALANCE_DEFAULT = parseEther("0.001");

const db = createDb(config.databaseUrl);
const ago = (ms: number) => new Date(Date.now() - ms);

/**
 * Tells the operator when something goes wrong, and again every `repeatMs`
 * while it stays wrong.
 */
async function report(
  key: string,
  isWrong: boolean,
  event: string,
  data: Record<string, unknown>,
  repeatMs = HOUR_MS,
): Promise<void> {
  const [row] = await db.select().from(systemStatus).where(eq(systemStatus.key, key));
  const told = row?.value === "true";
  if (isWrong) {
    if (told && Date.now() - row.updatedAt.getTime() < repeatMs) return;
    await alertOperator(event, data);
  } else {
    if (!told) return;
    console.log(`[Alert] ${key} is over`);
  }
  const value = String(isWrong);
  await db
    .insert(systemStatus)
    .values({ key, value })
    .onConflictDoUpdate({ target: systemStatus.key, set: { value, updatedAt: new Date() } });
}

async function checkBalance(
  label: "relayer" | "keeper",
  privateKey: `0x${string}`,
  deployment: (typeof deployments)[number],
): Promise<void> {
  const { address } = privateKeyToAccount(privateKey);
  const { chain, networkKey, livemode, rpcUrl } = deployment;
  const { symbol } = chain.nativeCurrency;
  const balance = await createPublicClient({ chain, transport: http(rpcUrl) }).getBalance({
    address,
  });
  const threshold = LOW_BALANCE[symbol] ?? LOW_BALANCE_DEFAULT;
  // One flag per network: a low test wallet must not hide a low live one.
  await report(
    `${label}_balance_low_fired:${networkKey}`,
    balance < threshold,
    `system.${label}_balance_low`,
    {
      networkKey,
      livemode,
      address,
      balance: `${formatEther(balance)} ${symbol}`,
      threshold: `${formatEther(threshold)} ${symbol}`,
    },
    24 * HOUR_MS,
  );
}

/**
 * Charges that are late because of us. A customer who cannot pay is past due or
 * failed at the first try, so a row that is still active or in trial was never
 * tried: a key without its role, a dead RPC, a listener that is behind.
 */
async function checkKeeper(): Promise<void> {
  const late = ago(30 * MINUTE_MS);
  const waiting = await db.$count(
    subscriptions,
    and(
      inArray(
        subscriptions.networkKey,
        deployments.map((d) => d.networkKey),
      ),
      eq(subscriptions.isGift, false),
      or(
        and(eq(subscriptions.status, "active"), lt(subscriptions.nextChargeDate, late)),
        and(eq(subscriptions.status, "trialing"), lt(subscriptions.trialEndsAt, late)),
        and(
          eq(subscriptions.status, "past_due"),
          eq(subscriptions.lastChargeError, "operator_error"),
          lt(subscriptions.lastChargeAttemptAt, late),
        ),
      ),
    ),
  );
  await report("keeper_failure_rate_high_fired", waiting > 0, "system.keeper_failure_rate_high", {
    waiting,
    lateForMinutes: 30,
    problems: getKeeperProblems(),
  });
}

async function checkWebhooks(): Promise<void> {
  const [{ failed, total }] = await db
    .select({
      failed: sql<number>`cast(count(*) filter (where ${webhookDeliveries.status} = 'failed') as int)`,
      total: sql<number>`cast(count(*) as int)`,
    })
    .from(webhookDeliveries)
    .where(gte(webhookDeliveries.createdAt, ago(HOUR_MS)));
  await report(
    "webhook_failure_rate_high_fired",
    total >= 10 && failed / total > 0.3,
    "system.webhook_failure_rate_high",
    { failed, total, windowMinutes: 60 },
  );
}

async function checkUnmatched(): Promise<void> {
  const pending = await db.$count(
    unmatchedEvents,
    and(eq(unmatchedEvents.status, "pending"), lt(unmatchedEvents.createdAt, ago(10 * MINUTE_MS))),
  );
  await report(
    "unmatched_retry_queue_deep_fired",
    pending > 50,
    "system.unmatched_retry_queue_deep",
    { pending, olderThanMinutes: 10 },
  );
}

async function checkTrials(): Promise<void> {
  // Trials that ended in the last day. A renewal must not count as a trial.
  const [{ failed, total }] = await db
    .select({
      failed: sql<number>`cast(count(*) filter (where ${subscriptions.status} = 'trial_conversion_failed') as int)`,
      total: sql<number>`cast(count(*) as int)`,
    })
    .from(subscriptions)
    .where(
      and(
        sql`${subscriptions.status} IN ('active', 'trial_conversion_failed')`,
        gte(subscriptions.trialEndsAt, ago(24 * HOUR_MS)),
        lt(subscriptions.trialEndsAt, new Date()),
      ),
    );
  await report(
    "trial_conversion_failure_rate_high_fired",
    total >= 3 && failed / total > 0.25,
    "system.trial_conversion_failure_rate_high",
    { failed, total, windowHours: 24 },
  );
}

/** Every check on its own: a dead network must not silence the others. */
export async function runAlertChecks(): Promise<void> {
  const { relayerPrivateKey, keeperPrivateKey } = config;
  const checks: Array<[string, () => Promise<void>]> = [
    ["keeper", checkKeeper],
    ["webhooks", checkWebhooks],
    ["unmatched events", checkUnmatched],
    ["trials", checkTrials],
  ];
  for (const d of deployments) {
    if (relayerPrivateKey) {
      checks.push([
        `relayer balance on ${d.networkKey}`,
        () => checkBalance("relayer", relayerPrivateKey, d),
      ]);
    }
    checks.push([
      `keeper balance on ${d.networkKey}`,
      () => checkBalance("keeper", keeperPrivateKey, d),
    ]);
  }
  await Promise.all(
    checks.map(([name, check]) =>
      check().catch((err) =>
        // An RPC error carries the address of the node, often with its key.
        console.error(`[Alert] Could not check ${name}: ${err instanceof Error ? err.name : "error"}`),
      ),
    ),
  );
}

export function startAlertsLoop(): void {
  void runAlertChecks();
  setInterval(runAlertChecks, CHECK_INTERVAL_MS);
  console.log(`[Alert] Checks run every ${CHECK_INTERVAL_MS / 1000}s`);
}
