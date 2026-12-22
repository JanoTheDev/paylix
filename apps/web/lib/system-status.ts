import { createPublicClient, http, parseEther } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { getDeployments } from "@paylix/config/deployments";

export interface ServiceBalance {
  configured: boolean;
  low: boolean;
}

const LOW_BALANCE_WEI = parseEther("0.001");
const KEEP_MS = 60_000;
const RPC_TIMEOUT_MS = 3_000;

const known = new Map<string, { until: number; low: Promise<boolean> }>();

/** Is the account short of gas on a network? One that does not answer in time counts as fine. */
async function readLow(address: `0x${string}`): Promise<boolean> {
  const answers = await Promise.allSettled(
    getDeployments().map((d) =>
      createPublicClient({
        chain: d.chain,
        transport: http(d.rpcUrl, { timeout: RPC_TIMEOUT_MS, retryCount: 0 }),
      }).getBalance({ address }),
    ),
  );
  return answers.some((a) => a.status === "fulfilled" && a.value < LOW_BALANCE_WEI);
}

/**
 * The state of an account that pays gas. Every open dashboard asks for it, so
 * the chains are asked at most once a minute for all of them.
 */
export async function serviceBalance(privateKey: string | undefined): Promise<ServiceBalance> {
  const key = privateKey?.replace(/^0x/, "") ?? "";
  if (!/^[0-9a-fA-F]{64}$/.test(key)) return { configured: false, low: false };
  let address: `0x${string}`;
  try {
    address = privateKeyToAccount(`0x${key}`).address;
  } catch {
    return { configured: false, low: false };
  }
  let entry = known.get(address);
  if (!entry || entry.until < Date.now()) {
    entry = { until: Date.now() + KEEP_MS, low: readLow(address).catch(() => false) };
    known.set(address, entry);
  }
  return { configured: true, low: await entry.low };
}
