import { createDb } from "@paylix/db/client";
import { runCheckoutRecoveryTick } from "./abandonment";
import { startAlertsLoop } from "./alerts";
import { writeHeartbeat } from "./chain-health";
import { config, deployments, parsePositiveIntEnv } from "./config";
import { errorText } from "./error-text";
import {
  getKeeperProblems,
  RECEIPT_TIMEOUT_MS,
  runKeeper,
  stopKeeper,
  sweepLongPastDue,
} from "./keeper";
import {
  getChainHealth,
  isChainCaughtUp,
  startListener,
  stopListener,
  waitForListenerDrain,
} from "./listener";
import { startEmailSender, stopEmailSender } from "./mail";
import {
  runTrialConverterTick,
  runTrialReminderTick,
  runTrialStartedEmailTick,
} from "./trial-converter";
import { retryUnmatchedEvents } from "./unmatched";
import { startWebhookSender, stopWebhookSender } from "./webhook-dispatch";

const db = createDb(config.databaseUrl);

// A charge that waits for its receipt must not be cut off.
const SHUTDOWN_TIMEOUT_MS = RECEIPT_TIMEOUT_MS + 30_000;

let shuttingDown = false;
const running = new Set<Promise<void>>();

/**
 * Runs the steps now and then again `intervalMs` after they finished, so a slow
 * run never overlaps itself. A step that fails does not stop the ones after it.
 */
function every(intervalMs: number, steps: Array<() => Promise<unknown>>): void {
  const run = (async () => {
    for (const step of steps) {
      if (shuttingDown) return;
      try {
        await step();
      } catch (err) {
        console.error(`[Indexer] A background job failed: ${errorText(err)}`);
      }
    }
  })();
  running.add(run);
  void run.finally(() => {
    running.delete(run);
    if (!shuttingDown) setTimeout(() => every(intervalMs, steps), intervalMs);
  });
}

const heartbeat = () => writeHeartbeat(db, getChainHealth(), getKeeperProblems());

async function shutdown(signal: string): Promise<void> {
  if (shuttingDown) return;
  shuttingDown = true;
  console.log(`[Indexer] ${signal} received, finishing what is under way...`);
  stopListener();
  stopKeeper();
  const drained = await Promise.race([
    Promise.all([
      waitForListenerDrain(),
      stopWebhookSender(),
      stopEmailSender(),
      Promise.allSettled(running),
    ]).then(() => true),
    new Promise<false>((resolve) => setTimeout(() => resolve(false), SHUTDOWN_TIMEOUT_MS)),
  ]);
  if (!drained) {
    console.error(`[Indexer] Not finished after ${SHUTDOWN_TIMEOUT_MS} ms, exiting anyway`);
  }
  console.log("[Indexer] Shutdown complete.");
  process.exit(0);
}

console.log("Paylix Indexer + Keeper");
for (const deployment of deployments) {
  console.log(`  - ${deployment.networkKey} (${deployment.livemode ? "live" : "test"})`);
}

process.on("SIGTERM", () => void shutdown("SIGTERM"));
process.on("SIGINT", () => void shutdown("SIGINT"));

// Nothing waits for the listener: a network that is long behind, or dead, must
// not hold up the others, the webhooks or the heartbeat.
startWebhookSender();
startEmailSender();
startListener();

const keeperIntervalMs = parsePositiveIntEnv("KEEPER_INTERVAL_MS", 30_000);
every(10_000, [heartbeat]);
every(keeperIntervalMs, [() => runKeeper(isChainCaughtUp), sweepLongPastDue]);
// Beside the keeper, which a stuck network can hold for minutes.
every(keeperIntervalMs, [
  () => runTrialConverterTick(isChainCaughtUp),
  runTrialReminderTick,
  runTrialStartedEmailTick,
  runCheckoutRecoveryTick,
]);
every(30_000, [retryUnmatchedEvents]);
startAlertsLoop();

console.log("[Indexer] Running. Press Ctrl+C to stop.");
