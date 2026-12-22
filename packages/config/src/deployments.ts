import { type Chain } from "viem";
import { NETWORKS, type NetworkKey } from "./network-registry";

export interface Deployment {
  networkKey: NetworkKey;
  livemode: boolean;
  rpcUrl: string;
  paymentVault: `0x${string}`;
  subscriptionManager: `0x${string}`;
  /** Older payment contracts, whose last payments may not have been read yet. */
  retiredPaymentVaults: `0x${string}`[];
  /** Older contracts on this network that still have subscribers. */
  retiredSubscriptionManagers: `0x${string}`[];
  chain: Chain;
}

type Env = Record<string, string | undefined>;

function envPrefix(networkKey: NetworkKey): string {
  return networkKey.replace(/-/g, "_").toUpperCase();
}

function envKeys(networkKey: NetworkKey) {
  const p = envPrefix(networkKey);
  return {
    rpcUrl: `${p}_RPC_URL`,
    paymentVault: `${p}_PAYMENT_VAULT`,
    subscriptionManager: `${p}_SUBSCRIPTION_MANAGER`,
    retiredPaymentVaults: `${p}_RETIRED_PAYMENT_VAULTS`,
    retiredSubscriptionManagers: `${p}_RETIRED_SUBSCRIPTION_MANAGERS`,
  };
}

function isAddress(v: string): v is `0x${string}` {
  return /^0x[0-9a-fA-F]{40}$/.test(v);
}

/** Empty, all zeros, or text such as `0x...` and `0xYOUR_ADDRESS`. */
function isUnset(v: string | undefined): boolean {
  const value = v?.trim() ?? "";
  return value === "" || /^0x0*$/i.test(value) || /\.\.\.|your|<|>/i.test(value);
}

function requireAddress(env: Env, key: string): `0x${string}` {
  if (isUnset(env[key])) {
    throw new Error(`${key} is required when its deployment group is active`);
  }
  const v = env[key]!.trim();
  if (!isAddress(v)) throw new Error(`${key} is not a valid Ethereum address: ${v}`);
  return v;
}

/** The comma-separated addresses in `key`, without `current`. */
function retiredAddresses(env: Env, key: string, current: string): `0x${string}`[] {
  return (env[key] ?? "")
    .split(",")
    .map((address) => address.trim())
    .filter((address) => !isUnset(address))
    .map((address) => {
      if (isAddress(address)) return address;
      throw new Error(`${key} holds an invalid Ethereum address: ${address}`);
    })
    .filter((address) => address.toLowerCase() !== current.toLowerCase());
}

/**
 * Parse per-chain deployment groups from env. A group is active once it names a
 * contract; then the RPC URL and both contracts are required. A group whose
 * contracts are empty, zero or placeholders is skipped, so a copied
 * `.env.example` does not start a network that has nothing on it.
 *
 * Env naming scheme: `${NETWORK_KEY_UPPER}_RPC_URL` / `_PAYMENT_VAULT` /
 * `_SUBSCRIPTION_MANAGER`, with hyphens replaced by underscores. Examples:
 *   BASE_SEPOLIA_RPC_URL, ARBITRUM_PAYMENT_VAULT, POLYGON_AMOY_SUBSCRIPTION_MANAGER.
 * Optional, comma-separated: `_RETIRED_PAYMENT_VAULTS`, `_RETIRED_SUBSCRIPTION_MANAGERS`.
 */
export function parseDeployments(env: Env): Deployment[] {
  const out: Deployment[] = [];

  for (const [key, network] of Object.entries(NETWORKS)) {
    const k = envKeys(key as NetworkKey);
    if (isUnset(env[k.paymentVault]) && isUnset(env[k.subscriptionManager])) continue;

    const rpcUrl = env[k.rpcUrl]?.trim();
    if (!rpcUrl) {
      throw new Error(`${k.rpcUrl} is required when its deployment group is active`);
    }
    const subscriptionManager = requireAddress(env, k.subscriptionManager);
    const paymentVault = requireAddress(env, k.paymentVault);

    out.push({
      networkKey: key as NetworkKey,
      livemode: network.environment === "mainnet",
      rpcUrl,
      paymentVault,
      subscriptionManager,
      retiredPaymentVaults: retiredAddresses(env, k.retiredPaymentVaults, paymentVault),
      retiredSubscriptionManagers: retiredAddresses(
        env,
        k.retiredSubscriptionManagers,
        subscriptionManager,
      ),
      chain: network.viemChain,
    });
  }

  if (out.length === 0) {
    const sample = envKeys("base-sepolia" as NetworkKey);
    throw new Error(
      `No deployments could be parsed — set at least one group of ${sample.rpcUrl} / ${sample.paymentVault} / ${sample.subscriptionManager} (or the equivalents for any other supported chain)`,
    );
  }

  return out;
}

/** Every payment contract on this network, current one first. */
export function paymentVaultsOf(deployment: Deployment): `0x${string}`[] {
  return [deployment.paymentVault, ...deployment.retiredPaymentVaults];
}

/** Every contract on this network that may hold live subscriptions, current one first. */
export function subscriptionManagersOf(deployment: Deployment): `0x${string}`[] {
  return [deployment.subscriptionManager, ...deployment.retiredSubscriptionManagers];
}

export function getDeployments(): Deployment[] {
  return parseDeployments(process.env);
}
