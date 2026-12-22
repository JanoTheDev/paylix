import {
  BaseError,
  createPublicClient,
  createWalletClient,
  type HttpRequestError,
  http,
  parseAbi,
} from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { faucetMints } from "@paylix/db/schema";
import { eq, gt, sql } from "drizzle-orm";
import { db } from "./db";
import type { WebDeployment } from "./deployment";
import { checkFaucetLimits, FAUCET_WINDOW_MS, type FaucetLimitDecision } from "./faucet-limits";

const mockUsdcAbi = parseAbi([
  "function mint(address to, uint256 amount) external",
]);

export interface MintResult {
  txHash: `0x${string}`;
  blockNumber: bigint;
}

class MintReverted extends Error {}

/** True when the network may have taken a mint whose answer never came. */
function mayHaveBeenSent(error: unknown): boolean {
  if (!(error instanceof BaseError)) return false;
  const lost = error.walk((e) => {
    const { body } = e as HttpRequestError;
    return Boolean(body && "method" in body && body.method === "eth_sendRawTransaction");
  });
  // Said to a second try, when only the answer to the first one was lost.
  return lost !== null || /already known|nonce too low/i.test(error.message);
}

export async function mintMockUsdc(
  deployment: WebDeployment,
  toAddress: `0x${string}`,
  amountWei: bigint,
  onSent?: (txHash: string) => Promise<unknown>,
): Promise<MintResult> {
  const key = process.env.MOCK_USDC_MINTER_PRIVATE_KEY as `0x${string}` | undefined;
  if (!key) {
    throw new Error("MOCK_USDC_MINTER_PRIVATE_KEY is not configured");
  }

  const account = privateKeyToAccount(key);
  const walletClient = createWalletClient({
    account,
    chain: deployment.chain,
    transport: http(deployment.rpcUrl),
  });
  const publicClient = createPublicClient({
    chain: deployment.chain,
    transport: http(deployment.rpcUrl),
  });

  const txHash = await walletClient.writeContract({
    address: deployment.usdcAddress,
    abi: mockUsdcAbi,
    functionName: "mint",
    args: [toAddress, amountWei],
  });

  await onSent?.(txHash);

  const receipt = await publicClient.waitForTransactionReceipt({ hash: txHash });
  if (receipt.status !== "success") throw new MintReverted(`MockUSDC mint reverted: ${txHash}`);

  return { txHash, blockNumber: receipt.blockNumber };
}

/**
 * Mints test tokens within the limits per wallet and per day. The row is
 * written before anything is sent, under a lock, so requests at the same moment
 * count each other. Throws when the mint fails. The wallet may then try again,
 * unless tokens may still be on their way.
 */
export async function mintWithinLimits(
  deployment: WebDeployment,
  toAddress: string,
  amount: bigint,
  from: { source: string; organizationId: string; checkoutSessionId?: string },
): Promise<{ ok: true; txHash: string } | Extract<FaucetLimitDecision, { ok: false }>> {
  const walletAddress = toAddress.toLowerCase();

  const reserved = await db.transaction(async (tx) => {
    await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended('faucet', 0))`);
    const [used] = await tx
      .select({
        total: sql<string>`coalesce(sum(${faucetMints.amount}), 0)`,
        wallet: sql<number>`(count(*) filter (where lower(${faucetMints.walletAddress}) = ${walletAddress}))::int`,
      })
      .from(faucetMints)
      .where(gt(faucetMints.createdAt, new Date(Date.now() - FAUCET_WINDOW_MS)));
    const decision = checkFaucetLimits({
      walletAddress: toAddress,
      requestedAmount: amount,
      walletMintsInWindow: used.wallet,
      globalMintedInWindow: BigInt(used.total),
      now: new Date(),
    });
    if (!decision.ok) return decision;
    const [row] = await tx
      .insert(faucetMints)
      .values({
        ...from,
        walletAddress,
        amount,
        txHash: "pending",
        chainId: deployment.chainId,
        livemode: false,
      })
      .returning({ id: faucetMints.id });
    return { ok: true as const, id: row.id };
  });
  if (!reserved.ok) return reserved;

  let sent = false;
  try {
    const { txHash } = await mintMockUsdc(deployment, walletAddress as `0x${string}`, amount, (hash) => {
      sent = true;
      return db.update(faucetMints).set({ txHash: hash }).where(eq(faucetMints.id, reserved.id));
    });
    return { ok: true, txHash };
  } catch (error) {
    if (error instanceof MintReverted || !(sent || mayHaveBeenSent(error))) {
      await db.delete(faucetMints).where(eq(faucetMints.id, reserved.id));
    }
    // viem's full message holds the RPC address, and with it its key.
    throw new Error(error instanceof BaseError ? error.shortMessage : (error as Error).message);
  }
}
