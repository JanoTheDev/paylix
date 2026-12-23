import {
  createPublicClient,
  createWalletClient,
  http,
  keccak256,
  BaseError,
  RpcRequestError,
  TransactionNotFoundError,
  TransactionReceiptNotFoundError,
  type Transaction,
} from "viem";
import type { PrivateKeyAccount } from "viem/accounts";
import { maxRelayedGas } from "@paylix/config/networks";
import type { Database } from "@paylix/db/client";
import { NonceTakenError, withRelayerNonce } from "@paylix/db/relayer-queue";
import type { Route } from "./chain-subscription";
import { parsePositiveIntEnv } from "./config";

export const RECEIPT_TIMEOUT_MS = parsePositiveIntEnv("KEEPER_RECEIPT_TIMEOUT_MS", 120_000);

/** The node refused the transaction: it is certain that it will not land. */
export class NotSentError extends Error {}

/** Both are thrown inside the queue, so that it counts the nonce as unused. */
class CalledOffError extends Error {}
/** Nobody can tell whether it went out. The node's own count decides about the nonce. */
class UnclearError extends Error {
  constructor(readonly hash: `0x${string}`) {
    super();
  }
}

/**
 * Signs, reports the hash, then broadcasts. `store` runs before anybody else
 * can know the transaction, so a crash at any point leaves a hash to look up;
 * when it answers false nothing is sent and the result is null.
 *
 * An unclear error after the broadcast is not an error here: the hash is
 * known, and its receipt tells what happened. Pass `replace` to push out a
 * transaction that is stuck: same nonce, higher fee, so only one can land.
 */
export async function sendTx(input: {
  db: Database;
  route: Route;
  account: PrivateKeyAccount;
  data: `0x${string}`;
  replace?: Transaction;
  store: (hash: `0x${string}`) => Promise<boolean>;
}): Promise<`0x${string}` | null> {
  const { db, route, account, data, replace, store } = input;
  const { chain, rpcUrl } = route.deployment;
  const wallet = createWalletClient({ account, chain, transport: http(rpcUrl) });
  // No silent resend: a second answer about our own first try would read as
  // "nonce taken" and we would sign another transaction.
  const once = createPublicClient({ chain, transport: http(rpcUrl, { retryCount: 0 }) });

  const isSameCall = replace?.input.toLowerCase() === data.toLowerCase();

  const send = async (nonce: number) => {
    // The stuck transaction may count in an estimate, which then says "not due".
    const prepared = await wallet.prepareTransactionRequest({
      to: route.manager,
      data,
      nonce,
      gas: isSameCall ? replace?.gas : undefined,
    });
    if (prepared.gas > maxRelayedGas(chain.id)) {
      throw new NotSentError(`This call needs too much gas: ${prepared.gas}`);
    }
    // Only an upper bound: it must not get stuck when the base fee rises.
    if (prepared.maxFeePerGas !== undefined) prepared.maxFeePerGas *= 2n;
    const request = {
      ...prepared,
      ...(isSameCall ? {} : { gas: (prepared.gas * 5n) / 4n }),
      ...(replace ? higherFees(prepared, replace) : {}),
    };
    const raw = await wallet.signTransaction(request as never);
    const hash = keccak256(raw);
    if (!(await store(hash))) throw new CalledOffError();
    try {
      await once.sendRawTransaction({ serializedTransaction: raw });
    } catch (err) {
      const answer = nodeAnswer(err);
      if (NONCE_TAKEN.test(answer)) {
        throw replace ? new NotSentError(answer) : new NonceTakenError(answer);
      }
      if (REFUSED.test(answer)) throw new NotSentError(answer);
      if (!ALREADY_THERE.test(answer)) throw new UnclearError(hash);
    }
    return hash;
  };

  try {
    // A replacement reuses a nonce that is already ours.
    if (replace) return await send(replace.nonce);
    return await withRelayerNonce(
      db,
      { chainId: chain.id, address: account.address },
      () => route.client.getTransactionCount({ address: account.address, blockTag: "pending" }),
      send,
    );
  } catch (err) {
    if (err instanceof CalledOffError) return null;
    if (err instanceof UnclearError) {
      console.warn(`[Tx] Unclear answer while sending ${err.hash}, waiting for its receipt`);
      return err.hash;
    }
    if (err instanceof NonceTakenError) throw new NotSentError((err as Error).message);
    throw err;
  }
}

type Fees = {
  gasPrice?: bigint;
  maxFeePerGas?: bigint;
  maxPriorityFeePerGas?: bigint;
};

/** Nodes want at least 10% more before they swap a transaction. */
function higherFees(now: Fees, stuck: Fees): Fees {
  const raise = (fresh?: bigint, old?: bigint) => {
    const least = ((old ?? 0n) * 5n) / 4n + 1n;
    return fresh !== undefined && fresh > least ? fresh : least;
  };
  if (now.maxFeePerGas === undefined) return { gasPrice: raise(now.gasPrice, stuck.gasPrice) };
  return {
    maxFeePerGas: raise(now.maxFeePerGas, stuck.maxFeePerGas),
    maxPriorityFeePerGas: raise(now.maxPriorityFeePerGas, stuck.maxPriorityFeePerGas),
  };
}

// Only these are certain. A gateway can pass a transaction on and still answer
// with an error of its own. The web app's relayer reads answers the same way.
const REFUSED =
  /insufficient funds|intrinsic gas|underpriced|gas limit|less than block base fee|fee cap|invalid sender|invalid chain/i;
const NONCE_TAKEN = /nonce (is )?too low|replacement transaction underpriced|nonce has already been used/i;
const ALREADY_THERE = /already known|already imported|known transaction/i;

function nodeAnswer(err: unknown): string {
  const answer = err instanceof BaseError ? err.walk((e) => e instanceof RpcRequestError) : null;
  return answer instanceof RpcRequestError ? answer.details : "";
}

export type SentTx =
  | { state: "landed"; ok: boolean; logs: Awaited<ReturnType<Route["client"]["getTransactionReceipt"]>>["logs"] }
  | { state: "pending"; tx: Transaction }
  /** The node has never heard of it, or forgot it. */
  | { state: "unknown" };

/** The transaction to replace: still waiting, and sent by this wallet, so the nonce is its own. */
export function stuckTx(sent: SentTx | null, account: PrivateKeyAccount): Transaction | undefined {
  if (sent?.state !== "pending") return undefined;
  return sent.tx.from.toLowerCase() === account.address.toLowerCase() ? sent.tx : undefined;
}

/** Throws when the RPC fails, so "unknown" really is the node's answer. */
export async function lookUpTx(route: Route, hash: `0x${string}`): Promise<SentTx> {
  try {
    const receipt = await route.client.getTransactionReceipt({ hash });
    return { state: "landed", ok: receipt.status === "success", logs: receipt.logs };
  } catch (err) {
    if (!(err instanceof TransactionReceiptNotFoundError)) throw err;
  }
  try {
    return { state: "pending", tx: (await route.client.getTransaction({ hash })) as Transaction };
  } catch (err) {
    if (!(err instanceof TransactionNotFoundError)) throw err;
    return { state: "unknown" };
  }
}

export async function waitForTx(route: Route, hash: `0x${string}`) {
  const receipt = await route.client.waitForTransactionReceipt({
    hash,
    timeout: RECEIPT_TIMEOUT_MS,
  });
  return { ok: receipt.status === "success", logs: receipt.logs };
}
