import {
  type Deployment,
  paymentVaultsOf,
  subscriptionManagersOf,
} from "@paylix/config/deployments";
import { NETWORKS } from "@paylix/config/networks";
import {
  BaseError,
  ContractFunctionRevertedError,
  ContractFunctionZeroDataError,
  createPublicClient,
  http,
  type Log,
  parseAbi,
  type PublicClient,
} from "viem";
import { deployments, parseNonNegativeIntEnv, parsePositiveIntEnv } from "./config";
import { getLastBlock, setLastBlock } from "./cursor";
import { errorText } from "./error-text";
import { type ChainEvent, decodeLogs, MANAGER_EVENTS, VAULT_EVENTS } from "./events";
import {
  type BlockTag,
  type HeadBlockClient,
  resolveHeadBlock,
  VALID_BLOCK_TAGS,
} from "./head-block";
import { processWindow } from "./process-window";
import { sleep, withRateLimitRetry } from "./rpc-retry";
import { applyOrKeep } from "./unmatched";

// Events count once they are some blocks deep: `confirmations` of the network,
// or INDEXER_CONFIRMATIONS for all of them. INDEXER_BLOCK_TAG=safe|finalized
// waits for the chain's own finality instead, which takes minutes.
const rawBlockTag = process.env.INDEXER_BLOCK_TAG?.trim();
if (rawBlockTag && !VALID_BLOCK_TAGS.includes(rawBlockTag as BlockTag)) {
  throw new Error(
    `[Listener] INDEXER_BLOCK_TAG must be one of ${VALID_BLOCK_TAGS.join("|")}, got "${rawBlockTag}"`,
  );
}
const BLOCK_TAG = rawBlockTag ? (rawBlockTag as BlockTag) : undefined;
if (BLOCK_TAG === "latest") {
  console.warn(
    "[Listener] INDEXER_BLOCK_TAG=latest reads unconfirmed blocks. A payment that is undone later stays recorded.",
  );
}

// Alchemy's free plan allows 10 blocks per eth_getLogs.
const CHUNK_BLOCKS = BigInt(parsePositiveIntEnv("BACKFILL_CHUNK_SIZE", 10));
const CHUNK_DELAY_MS = parseNonNegativeIntEnv("BACKFILL_DELAY_MS", 250);

// Every poll reads the last blocks again. Behind one RPC address are often
// several nodes, and one that lags answers "no events" for a block it does not
// have yet. Repeating an event changes nothing.
const REREAD_BLOCKS = 8n;

const FAILURES_UNTIL_DEGRADED = 3;

// Neither a database query nor the body of an RPC answer has a time limit. A
// loop that waits for one says nothing, so somebody else has to look.
const WATCH_MS = 10_000;
const QUIET_UNTIL_DEGRADED = (3 * 60_000) / WATCH_MS;
const QUIET_UNTIL_EXIT = (10 * 60_000) / WATCH_MS;

const VERSION_ABI = parseAbi(["function version() view returns (string)"]);

/** What runs for one network. */
interface ChainState {
  deployment: Deployment;
  tag: string;
  head: bigint | null;
  cursor: bigint | null;
  /** All blocks up to the head were read at least once since the start. */
  caughtUp: boolean;
  failures: number;
  lastError: string | null;
  contractVersion: string | null;
  /** What the loop does now, for the log when it hangs. */
  step: string;
  /** Looks since the loop last got on. Counted, so a computer that slept is no hang. */
  quiet: number;
}

export type ChainStatus = "starting" | "ok" | "degraded";

export interface ChainHealth {
  networkKey: string;
  livemode: boolean;
  status: ChainStatus;
  head: string | null;
  cursor: string | null;
  contractVersion: string | null;
  error: string | null;
}

const chains: ChainState[] = [];
const loops = new Set<Promise<void>>();
let stopped = false;
let watch: ReturnType<typeof setInterval> | undefined;

function gotOn(chain: ChainState, step: string): void {
  chain.step = step;
  chain.quiet = 0;
}

/** Docker restarts a process that ended, not one that hangs. */
function endIfHung(): void {
  for (const chain of chains) {
    if (++chain.quiet < QUIET_UNTIL_EXIT) continue;
    console.error(
      `[Listener ${chain.tag}] No answer for 10 minutes while ${chain.step}. Ending the process, so that it is started again.`,
    );
    process.exit(1);
  }
}

function statusOf(chain: ChainState): ChainStatus {
  if (chain.quiet >= QUIET_UNTIL_DEGRADED) return "degraded";
  if (chain.failures >= FAILURES_UNTIL_DEGRADED) return "degraded";
  return chain.caughtUp ? "ok" : "starting";
}

export function getChainHealth(): ChainHealth[] {
  return chains.map((chain) => ({
    networkKey: chain.deployment.networkKey,
    livemode: chain.deployment.livemode,
    status: statusOf(chain),
    head: chain.head?.toString() ?? null,
    cursor: chain.cursor?.toString() ?? null,
    contractVersion: chain.contractVersion,
    error:
      chain.quiet >= QUIET_UNTIL_DEGRADED
        ? `No answer for minutes while ${chain.step}`
        : chain.lastError,
  }));
}

/** False while events of this network may still be waiting to be read. */
export function isChainCaughtUp(networkKey: string): boolean {
  return chains.some(
    (chain) => chain.deployment.networkKey === networkKey && statusOf(chain) === "ok",
  );
}

/**
 * Starts one loop per network and returns. The loops share nothing, so a dead
 * RPC stops only its own network, which goes on by itself once it answers.
 */
export function startListener(): void {
  if (deployments.length === 0) throw new Error("[Listener] No deployments configured");
  stopped = false;
  chains.length = 0;
  for (const deployment of deployments) {
    const chain: ChainState = {
      deployment,
      tag: deployment.networkKey,
      head: null,
      cursor: null,
      caughtUp: false,
      failures: 0,
      lastError: null,
      contractVersion: null,
      step: "starting",
      quiet: 0,
    };
    chains.push(chain);
    const loop = runChain(chain);
    loops.add(loop);
    void loop.finally(() => loops.delete(loop));
  }
  clearInterval(watch);
  watch = setInterval(endIfHung, WATCH_MS);
}

export function stopListener(): void {
  stopped = true;
  clearInterval(watch);
}

export async function waitForListenerDrain(): Promise<void> {
  await Promise.allSettled(loops);
}

export function createChainClient(deployment: Deployment): PublicClient {
  return createPublicClient({
    chain: deployment.chain,
    transport: http(deployment.rpcUrl),
    // viem keeps the block number for some seconds by the system clock. Set
    // back an hour, it would keep it for an hour, and no payment would be seen.
    cacheTime: 0,
  }) as PublicClient;
}

/** Every contract of this network, old and new. */
export function contractsOf(deployment: Deployment): `0x${string}`[] {
  return [...paymentVaultsOf(deployment), ...subscriptionManagersOf(deployment)];
}

/** The newest block that counts here: deep enough not to vanish any more. */
export function confirmedHead(client: PublicClient, deployment: Deployment): Promise<bigint> {
  const confirmations = confirmationsOf(deployment);
  return resolveHeadBlock(client as unknown as HeadBlockClient, {
    blockTag: BLOCK_TAG,
    confirmations,
    // Someone who asked for a tag did not ask for the unconfirmed tip.
    fallbackConfirmations: confirmations > 0n ? confirmations : 5n,
  });
}

const confirmationsOf = (deployment: Deployment) =>
  BigInt(
    parseNonNegativeIntEnv("INDEXER_CONFIRMATIONS", NETWORKS[deployment.networkKey].confirmations),
  );

/** All events of this deployment's contracts, old and new, in chain order. */
export async function fetchEvents(
  client: PublicClient,
  deployment: Deployment,
  fromBlock: bigint,
  toBlock: bigint,
): Promise<ChainEvent[]> {
  const logs = await withRateLimitRetry(
    () =>
      client.getLogs({
        address: contractsOf(deployment),
        events: [...VAULT_EVENTS, ...MANAGER_EVENTS],
        fromBlock,
        toBlock,
      }),
    `${deployment.networkKey} ${fromBlock}-${toBlock}`,
  );
  return decodeLogs(logs as Log[], deployment);
}

async function runChain(chain: ChainState): Promise<void> {
  const { deployment, tag } = chain;
  const network = NETWORKS[deployment.networkKey];
  const pollMs = parsePositiveIntEnv("RPC_POLL_INTERVAL_MS", network.pollIntervalMs);
  const client = createChainClient(deployment);
  console.log(
    `[Listener ${tag}] Payments ${paymentVaultsOf(deployment).join(", ")}, subscriptions ` +
      `${subscriptionManagersOf(deployment).join(", ")}, ` +
      `${BLOCK_TAG ? `block tag ${BLOCK_TAG}` : `${confirmationsOf(deployment)} confirmations`}, every ${pollMs} ms`,
  );

  while (!stopped) {
    try {
      const complete = await pollOnce(chain, client);
      if (chain.contractVersion === null) {
        gotOn(chain, "reading the contract version");
        await checkVersion(chain, client);
      }
      if (complete) {
        if (chain.failures >= FAILURES_UNTIL_DEGRADED) console.log(`[Listener ${tag}] Recovered`);
        if (!chain.caughtUp) console.log(`[Listener ${tag}] Caught up at block ${chain.cursor}`);
        chain.failures = 0;
        chain.lastError = null;
        chain.caughtUp = true;
      } else if (!stopped) {
        chain.failures += 1;
        chain.lastError ??= "A block range could not be read or recorded";
      }
    } catch (err) {
      chain.failures += 1;
      chain.lastError = errorText(err);
      console.error(
        `[Listener ${tag}] Poll failed (${chain.failures} in a row): ${chain.lastError}`,
      );
    }
    gotOn(chain, "waiting for the next look");
    const wait =
      chain.failures > 0
        ? Math.min(60_000, pollMs * 2 ** Math.min(chain.failures, 4))
        : pollMs;
    await sleepUntilStopped(wait);
  }
}

/** Reads everything up to the confirmed head. False when it stopped halfway. */
async function pollOnce(chain: ChainState, client: PublicClient): Promise<boolean> {
  const { deployment } = chain;
  const { networkKey } = deployment;
  gotOn(chain, "reading the newest block");
  const head = await confirmedHead(client, deployment);
  gotOn(chain, "reading the cursor from the database");
  chain.head = head;
  chain.cursor = await getLastBlock(networkKey);

  // A first start begins at the head, and remembers it before it reads. Later
  // ones go on where the last one stopped, however long ago that was: no block
  // is ever left out.
  if (chain.cursor === null && head > 0n) await setLastBlock(networkKey, head - 1n);
  const from =
    chain.cursor === null
      ? head
      : chain.cursor + 1n > REREAD_BLOCKS
        ? chain.cursor + 1n - REREAD_BLOCKS
        : 0n;
  if (from > head) return true;

  const { aborted } = await processWindow<ChainEvent>(
    {
      key: networkKey,
      chunkSize: CHUNK_BLOCKS,
      delayMs: CHUNK_DELAY_MS,
      isStopped: () => stopped,
      getEvents: (fromBlock, toBlock) => {
        gotOn(chain, `reading blocks ${fromBlock}-${toBlock}`);
        return fetchEvents(client, deployment, fromBlock, toBlock);
      },
      apply: async (event) => {
        gotOn(chain, `recording ${event.type} ${event.txHash}`);
        await applyOrKeep(event);
      },
      describe: (event) => `${event.type} ${event.txHash}`,
      setLastBlock: async (block) => {
        gotOn(chain, `storing the cursor ${block} in the database`);
        await setLastBlock(networkKey, block);
        if (chain.cursor === null || block > chain.cursor) chain.cursor = block;
      },
    },
    from,
    head,
  );
  return !aborted && !stopped;
}

/** Gasless checkout needs contracts of version 2; say so where the operator looks. */
async function checkVersion(chain: ChainState, client: PublicClient): Promise<void> {
  const { deployment, tag } = chain;
  const code = await client.getCode({ address: deployment.subscriptionManager });
  if (!code || code === "0x") {
    chain.contractVersion = "none";
    console.error(
      `[Listener ${tag}] There is no contract at ${deployment.subscriptionManager}. Check the address and the RPC network.`,
    );
    return;
  }
  try {
    chain.contractVersion = await client.readContract({
      address: deployment.subscriptionManager,
      abi: VERSION_ABI,
      functionName: "version",
    });
  } catch (err) {
    // Version 1 has no such function. A timeout says nothing; ask again later.
    const answered =
      err instanceof BaseError &&
      err.walk(
        (cause) =>
          cause instanceof ContractFunctionZeroDataError ||
          cause instanceof ContractFunctionRevertedError,
      );
    if (!answered) {
      console.warn(`[Listener ${tag}] The contract version could not be read: ${errorText(err)}`);
      return;
    }
    chain.contractVersion = "1";
  }
  if (chain.contractVersion !== "2") {
    console.error(
      `[Listener ${tag}] The contracts are version ${chain.contractVersion}, this server needs version 2. ` +
        `Payments without gas are refused until new contracts are deployed; existing subscriptions go on.`,
    );
  }
}

/** Sleeps in short slices, so a stop does not wait out the whole interval. */
async function sleepUntilStopped(ms: number): Promise<void> {
  // Not Date: a corrected system clock must not stop the polling.
  const deadline = performance.now() + ms;
  while (!stopped && performance.now() < deadline) {
    await sleep(Math.min(250, deadline - performance.now()));
  }
}
