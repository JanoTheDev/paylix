import { DrizzleQueryError, eq } from "drizzle-orm";
import { maxRelayedGas } from "@paylix/config/networks";
import { releaseRelay } from "@paylix/db/relay-state";
import { NonceTakenError, withRelayerNonce } from "@paylix/db/relayer-queue";
import { checkoutSessions } from "@paylix/db/schema";
import {
  BaseError,
  createWalletClient,
  Eip1559FeesNotSupportedError,
  encodeFunctionData,
  type EncodeFunctionDataParameters,
  type Hex,
  http,
  keccak256,
  parseTransaction,
  publicActions,
  recoverTransactionAddress,
  RpcRequestError,
  TransactionNotFoundError,
  TransactionReceiptNotFoundError,
  type TransactionSerialized,
} from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { db } from "./db";
import { resolveDeploymentForMode, type WebDeployment } from "./deployment";
import { MAX_PAYMENT_SIGNATURE_SECONDS } from "./typed-data";

/** Short, because a buyer waits and because the queue is held meanwhile. */
const RPC_TIMEOUT_MS = 6_000;

function getRelayerKey(): `0x${string}` {
  const raw = process.env.RELAYER_PRIVATE_KEY;
  if (!raw) {
    throw new Error(
      "RELAYER_PRIVATE_KEY is not set. Gasless payments require a relayer wallet. See docs/self-hosting for setup.",
    );
  }
  const key = raw.startsWith("0x") ? raw : `0x${raw}`;
  if (!/^0x[0-9a-fA-F]{64}$/.test(key)) {
    throw new Error(
      "RELAYER_PRIVATE_KEY must be a 32-byte hex string (66 chars including 0x prefix).",
    );
  }
  return key as `0x${string}`;
}

export function getRelayerAccount() {
  return privateKeyToAccount(getRelayerKey());
}

export function getRelayerAddress(): `0x${string}` {
  return getRelayerAccount().address;
}

function createClient(deployment: WebDeployment, retryCount: number) {
  return createWalletClient({
    account: getRelayerAccount(),
    chain: deployment.chain,
    transport: http(deployment.rpcUrl, { timeout: RPC_TIMEOUT_MS, retryCount }),
  }).extend(publicActions);
}

type RelayerClient = ReturnType<typeof createClient>;

/**
 * Returns a viem walletClient configured with the relayer account and the
 * given deployment's chain + RPC URL. Extended with public actions so the
 * same client can read (waitForTransactionReceipt, getBalance) and write.
 * `writeContract` waits its turn in the nonce queue every sender shares.
 *
 * Backend-only. This file must never be imported into a client component.
 */
export function createRelayerClient(deployment: WebDeployment): RelayerClient {
  const client = createClient(deployment, 1);
  return {
    ...client,
    writeContract: (async (args: EncodeFunctionDataParameters & { address: Hex }) => {
      const gas = await client.estimateContractGas(args as never);
      if (gas > maxRelayedGas(deployment.chainId)) {
        throw new RelayRejectedError(`This call needs too much gas: ${gas}`);
      }
      const sent = await sendFromRelayer(deployment, {
        to: args.address,
        data: encodeFunctionData(args),
        gas,
      });
      return sent.hash;
    }) as RelayerClient["writeContract"],
  };
}

/** The node refused the transaction. It was not sent. */
export class RelayRejectedError extends Error {}

export interface SignedTransaction {
  hash: Hex;
  raw: Hex;
}

/**
 * Signs and sends one transaction in the shared nonce queue. `beforeSend` gets
 * the signed bytes and has to store them; if it throws, nothing is sent.
 *
 * Throws when nothing was sent. `accepted: false` means nobody can tell: keep
 * the hash, send the same bytes again, and never sign a second transaction for
 * the same purpose.
 */
export async function sendFromRelayer(
  deployment: WebDeployment,
  call: { to: Hex; data: Hex; gas: bigint },
  beforeSend: (tx: SignedTransaction) => Promise<void> = async () => {},
): Promise<{ hash: Hex; accepted: boolean }> {
  const client = createClient(deployment, 0);
  const { account } = client;
  const fees = await currentFees(client);

  let sent: { hash: Hex; accepted: boolean } | null = null;
  try {
    await withRelayerNonce(
      db,
      { chainId: deployment.chainId, address: account.address },
      () => client.getTransactionCount({ address: account.address, blockTag: "pending" }),
      async (nonce) => {
        const raw = await account.signTransaction({
          ...fees,
          chainId: deployment.chainId,
          to: call.to,
          data: call.data,
          // Other transactions can land first and make this one dearer.
          gas: (call.gas * 12n) / 10n,
          nonce,
        });
        const hash = keccak256(raw);
        await beforeSend({ hash, raw });

        const outcome = await broadcast(client, { hash, raw });
        if (outcome === "nonce_taken") throw new NonceTakenError(`nonce ${nonce} is taken`);
        sent = { hash, accepted: outcome === "accepted" };
        // Leaves the nonce unused in our record: the node's own count decides.
        if (!sent.accepted) throw new Error("The node did not confirm the transaction");
      },
    );
  } catch (err) {
    if (!sent) throw err;
    console.error("[relayer] unclear after sending", (sent as { hash: Hex }).hash, safeMessage(err));
  }
  return sent!;
}

async function currentFees(client: RelayerClient) {
  try {
    const fees = await client.estimateFeesPerGas();
    // Only an upper bound: a payment must not get stuck when the base fee rises.
    return { type: "eip1559", ...fees, maxFeePerGas: fees.maxFeePerGas * 2n } as const;
  } catch (err) {
    if (!(err instanceof Eip1559FeesNotSupportedError)) throw err;
    return { type: "legacy", gasPrice: await client.getGasPrice() } as const;
  }
}

const REFUSED =
  /insufficient funds|intrinsic gas|underpriced|gas limit|less than block base fee|fee cap|invalid sender|invalid chain/i;
const NONCE_TAKEN = /nonce (is )?too low|replacement transaction underpriced|nonce has already been used/i;
const ALREADY_THERE = /already known|already imported|known transaction/i;

/**
 * Sends the bytes, the same ones again when the answer is unclear. A refusal
 * only counts while no earlier try could have reached the network.
 */
async function broadcast(
  client: RelayerClient,
  tx: SignedTransaction,
): Promise<"accepted" | "nonce_taken" | "unknown"> {
  let unclear = false;
  for (let attempt = 0; attempt < 3; attempt++) {
    if (attempt > 0) await new Promise((r) => setTimeout(r, 300 * attempt));
    try {
      await client.sendRawTransaction({ serializedTransaction: tx.raw });
      return "accepted";
    } catch (err) {
      const answer =
        err instanceof BaseError ? err.walk((e) => e instanceof RpcRequestError) : null;
      const text = answer instanceof RpcRequestError ? answer.details : "";
      if (ALREADY_THERE.test(text) || (await isKnown(client, tx.hash))) return "accepted";
      if (!unclear && NONCE_TAKEN.test(text)) return "nonce_taken";
      if (!unclear && REFUSED.test(text)) throw new RelayRejectedError(text);
      unclear = true;
      console.warn("[relayer] sending again", tx.hash, safeMessage(err));
    }
  }
  return "unknown";
}

async function isKnown(client: RelayerClient, hash: Hex): Promise<boolean> {
  try {
    return !!(await client.getTransaction({ hash }));
  } catch {
    return false;
  }
}

/**
 * RPC addresses carry the provider's key, and failed queries and contract calls
 * repeat their values (signatures, signed transactions), so none of it reaches a log.
 */
export function safeMessage(err: unknown): string {
  const text =
    err instanceof DrizzleQueryError
      ? `Database: ${err.cause?.message ?? "query failed"}`
      : err instanceof BaseError
        ? `${err.shortMessage} ${err.details ?? ""}`.trim()
        : err instanceof Error
          ? err.message
          : String(err);
  return text
    .replace(/\b(https?|wss?):\/\/[^\s"')]+/gi, "[url]")
    // Longer than a transaction hash.
    .replace(/0x[0-9a-f]{65,}/gi, "[data]")
    .slice(0, 1_000);
}

// ── What became of a relayed checkout ──────────────────────────────

export type RelayState = "none" | "pending" | "confirmed" | "reverted" | "dropped";

/** Deep enough that every node behind the RPC address agrees on it. */
const SETTLED_BLOCKS = 10n;

/**
 * Looks up the transaction stored on a checkout. `reverted` and `dropped` free
 * the checkout, so the buyer can sign again; that happens only when the stored
 * transaction can never succeed any more. While it still can, bytes the
 * network lost are sent again.
 */
export async function settleRelay(sessionId: string): Promise<RelayState> {
  const [session] = await db
    .select({
      status: checkoutSessions.status,
      livemode: checkoutSessions.livemode,
      hash: checkoutSessions.relayTxHash,
      raw: checkoutSessions.relayRawTx,
      relayedAt: checkoutSessions.relayedAt,
    })
    .from(checkoutSessions)
    .where(eq(checkoutSessions.id, sessionId));
  if (session?.status === "completed") return "confirmed";
  if (!session?.hash) return "none";

  const hash = session.hash as Hex;
  const free = async (state: "reverted" | "dropped") => {
    const freed = await db.transaction((tx) => releaseRelay(tx, sessionId, hash));
    return freed ? state : "pending";
  };

  try {
    const client = createClient(resolveDeploymentForMode(session.livemode), 1);
    const landed = async () => {
      const receipt = await receiptOf(client, hash);
      if (!receipt) return null;
      return receipt.status === "success" ? "confirmed" : free("reverted");
    };

    const first = await landed();
    if (first) return first;

    const head = await client.getBlock();
    const signatureEnd =
      (session.relayedAt?.getTime() ?? Date.now()) / 1000 + MAX_PAYMENT_SIGNATURE_SECONDS;
    let canLand = Number(head.timestamp) <= signatureEnd;
    if (canLand && session.raw) {
      const raw = session.raw as TransactionSerialized;
      const settledCount = await client.getTransactionCount({
        address: await recoverTransactionAddress({ serializedTransaction: raw }),
        blockNumber: head.number > SETTLED_BLOCKS ? head.number - SETTLED_BLOCKS : 0n,
      });
      canLand = settledCount <= (parseTransaction(raw).nonce ?? 0);
    }
    if (!canLand) return (await landed()) ?? (await free("dropped"));

    if (session.raw && !(await isPending(client, hash))) {
      await client.sendRawTransaction({ serializedTransaction: session.raw as Hex });
    }
  } catch (err) {
    console.warn("[relayer] could not settle", hash, safeMessage(err));
  }
  return "pending";
}

async function receiptOf(client: RelayerClient, hash: Hex) {
  try {
    return await client.getTransactionReceipt({ hash });
  } catch (err) {
    if (err instanceof TransactionReceiptNotFoundError) return null;
    throw err;
  }
}

async function isPending(client: RelayerClient, hash: Hex): Promise<boolean> {
  try {
    return !!(await client.getTransaction({ hash }));
  } catch (err) {
    if (err instanceof TransactionNotFoundError) return false;
    throw err;
  }
}
