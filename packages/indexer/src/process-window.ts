import { errorText } from "./error-text";
import { sleep as defaultSleep, withChunkRetry } from "./rpc-retry";

export interface ProcessWindowResult {
  events: number;
  /** Last block whose events are durably accounted for. */
  lastProcessed: bigint;
  /** True when the window stopped early without covering [from, to]. */
  aborted: boolean;
}

export interface ProcessWindowDeps<TEvent> {
  /** Network, for logs. */
  key: string;
  chunkSize: bigint;
  delayMs: number;
  isStopped: () => boolean;
  getEvents: (fromBlock: bigint, toBlock: bigint) => Promise<TEvent[]>;
  /** Records the event or keeps it for later. Throws when it could do neither. */
  apply: (event: TEvent) => Promise<void>;
  describe: (event: TEvent) => string;
  setLastBlock: (block: bigint) => Promise<void>;
  sleepFn?: (ms: number) => Promise<void>;
}

/**
 * Reads [fromBlock, toBlock] in chunks and moves the cursor ONLY past chunks
 * that were read and whose every event was recorded or kept. Reading a range
 * again is safe, leaving one out loses money.
 */
export async function processWindow<TEvent>(
  deps: ProcessWindowDeps<TEvent>,
  fromBlock: bigint,
  toBlock: bigint,
): Promise<ProcessWindowResult> {
  const { key, chunkSize, delayMs, isStopped, getEvents, apply, describe, setLastBlock } = deps;
  const sleepFn = deps.sleepFn ?? defaultSleep;

  let count = 0;
  let lastProcessed = fromBlock - 1n;
  const result = (aborted: boolean) => ({ events: count, lastProcessed, aborted });

  for (let start = fromBlock; start <= toBlock; start = lastProcessed + 1n) {
    if (isStopped()) break;
    const end = start + chunkSize - 1n > toBlock ? toBlock : start + chunkSize - 1n;

    let events: TEvent[];
    try {
      events = await withChunkRetry(() => getEvents(start, end), `${key} ${start}-${end}`, {
        maxAttempts: 3,
        isStopped,
        sleepFn,
      });
    } catch (err) {
      console.error(
        `[Listener ${key}] Blocks ${start}-${end} could not be read, trying again later: ${errorText(err)}`,
      );
      return result(true);
    }

    for (const event of events) {
      try {
        await apply(event);
      } catch (err) {
        console.error(
          `[Listener ${key}] ${describe(event)} could be neither recorded nor kept, ` +
            `reading blocks ${start}-${end} again later: ${errorText(err)}`,
        );
        return result(true);
      }
      count += 1;
    }

    await setLastBlock(end);
    lastProcessed = end;
    if (end < toBlock && delayMs > 0) await sleepFn(delayMs);
  }
  return result(false);
}
