import {
  createPublicClient,
  createWalletClient,
  http,
  keccak256,
  BaseError,
  HttpRequestError,
  RpcRequestError,
  TransactionNotFoundError,
  TransactionReceiptNotFoundError,
  type Transaction,
} from "viem";
import type { PrivateKeyAccount } from "viem/accounts";
import type { Database } from "@paylix/db/client";
import { NonceTakenError, withRelayerNonce } from "@paylix/db/relayer-queue";
import type { Route } from "./chain-subscription";
import { parsePositiveIntEnv } from "./config";

export const RECEIPT_TIMEOUT_MS = parsePositiveIntEnv("KEEPER_RECEIPT_TIMEOUT_MS", 120_000);

/** The node refused the transaction: it is certain that it will not land. */
export class NotSentError extends Error {}

/** Thrown inside the queue, so that it counts the nonce as unused. */
class CalledOffError extends Error {}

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

  const send = async (nonce: number) => {
    // The stuck transaction may count in an estimate, which then says "not due".
    const prepared = await wallet.prepareTransactionRequest({
      to: route.manager,
      data,
      nonce,
      gas: replace?.gas,
    });
    const request = replace
      ? { ...prepared, ...higherFees(prepared, replace) }
      : { ...prepared, gas: (prepared.gas * 5n) / 4n };
    const raw = await wallet.signTransaction(request as never);
    const hash = keccak256(raw);
    if (!(await store(hash))) throw new CalledOffError();
    try {
      await once.sendRawTransaction({ serializedTransaction: raw });
    } catch (err) {
      const answer = nodeRefusal(err);
      if (answer === null) {
        console.warn(`[Tx] Unclear answer while sending ${hash}, waiting for its receipt`);
      } else if (!replace && /nonce too low|replacement transaction underpriced/i.test(answer)) {
        throw new NonceTakenError(answer);
      } else if (!/already known|known transaction|already imported/i.test(answer)) {
        throw new NotSentError(answer);
      }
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

/** What the node said when it turned the transaction down; null when that is not certain. */
function nodeRefusal(err: unknown): string | null {
  if (!(err instanceof BaseError)) return null;
  const answer = err.walk((e) => e instanceof RpcRequestError);
  if (answer instanceof RpcRequestError) return answer.details;
  const status = err.walk((e) => e instanceof HttpRequestError) as HttpRequestError | null;
  if (status?.status && status.status >= 400 && status.status < 500) return `HTTP ${status.status}`;
  return null;
}

export type SentTx =
  | { state: "landed"; ok: boolean; logs: Awaited<ReturnType<Route["client"]["getTransactionReceipt"]>>["logs"] }
  | { state: "pending"; tx: Transaction }
  /** The node has never heard of it, or forgot it. */
  | { state: "unknown" };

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
