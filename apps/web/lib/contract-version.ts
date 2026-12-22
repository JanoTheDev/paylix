import {
  AbiDecodingZeroDataError,
  BaseError,
  ContractFunctionRevertedError,
  ContractFunctionZeroDataError,
  createPublicClient,
  http,
} from "viem";
import type { WebDeployment } from "./deployment";

/** The contract release this app signs and sends for. */
const REQUIRED_VERSION = "2";
const CACHE_TTL_MS = 10 * 60_000;

const VERSION_ABI = [
  {
    name: "version",
    type: "function",
    stateMutability: "view",
    inputs: [],
    outputs: [{ name: "", type: "string" }],
  },
] as const;

const current = new Map<string, number>();

/** For tests. */
export function clearContractVersionCache(): void {
  current.clear();
}

/**
 * Do both deployed contracts match this app? Older ones refuse every signature
 * the app asks for, without a reason, after the buyer signed. Only a yes is
 * remembered. Throws when the chain cannot be read.
 */
export async function areContractsCurrent(
  deployment: Pick<
    WebDeployment,
    "chain" | "chainId" | "rpcUrl" | "paymentVault" | "subscriptionManager"
  >,
): Promise<boolean> {
  const { paymentVault, subscriptionManager } = deployment;
  const key = `${deployment.chainId}:${paymentVault}:${subscriptionManager}`;
  if ((current.get(key) ?? 0) > Date.now()) return true;

  const client = createPublicClient({
    chain: deployment.chain,
    transport: http(deployment.rpcUrl),
  });
  const versions = await Promise.all(
    [paymentVault, subscriptionManager].map((address) =>
      client
        .readContract({ address, abi: VERSION_ABI, functionName: "version" })
        .catch((err) => {
          if (hasNoVersion(err)) return null;
          throw err;
        }),
    ),
  );
  if (versions.some((v) => v !== REQUIRED_VERSION)) {
    console.error(
      `[contracts] PaymentVault ${paymentVault} answers version ${versions[0]}, ` +
        `SubscriptionManager ${subscriptionManager} version ${versions[1]}, but this ` +
        `app needs ${REQUIRED_VERSION}. Gasless checkout is refused until the contracts ` +
        "are redeployed and their new addresses are set.",
    );
    return false;
  }
  current.set(key, Date.now() + CACHE_TTL_MS);
  return true;
}

function hasNoVersion(err: unknown): boolean {
  return (
    err instanceof BaseError &&
    !!err.walk(
      (e) =>
        e instanceof ContractFunctionRevertedError ||
        e instanceof ContractFunctionZeroDataError ||
        e instanceof AbiDecodingZeroDataError,
    )
  );
}
