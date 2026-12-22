/**
 * Thin re-export layer over @paylix/config/networks. Every file that used
 * to hardcode baseSepolia / base / 84532 should import from here.
 *
 * No module-level caching of process.env — each call to getActiveNetwork()
 * re-reads the env. This matches the spec's "explicit over implicit" rule.
 */

import {
  getActiveNetwork,
  type NetworkConfig,
  type NetworkKey,
} from "@paylix/config/networks";

const network = getActiveNetwork();

export const NETWORK: NetworkConfig = network;
export const NETWORK_KEY: NetworkKey = network.key;
export const CHAIN_ID: number = network.chainId;
export const CHAIN = network.viemChain;
export const IS_MAINNET: boolean = network.environment === "mainnet";

/**
 * Resolves a network config based on the caller's current mode.
 *
 * Per the CLAUDE.md invariant ("flipping NEXT_PUBLIC_NETWORK must switch the
 * whole app at once"), this deployment serves exactly one network — the one
 * pinned via `NEXT_PUBLIC_NETWORK`. If the caller's mode doesn't match the
 * active network's environment, that's a deployment/config mismatch and we
 * throw loudly instead of silently returning the wrong chain.
 */
export function getNetworkForMode(livemode: boolean): NetworkConfig {
  const wantsMainnet = livemode;
  const isMainnet = NETWORK.environment === "mainnet";
  if (wantsMainnet !== isMainnet) {
    throw new Error(
      `getNetworkForMode(${livemode}): active network '${NETWORK.key}' is ${NETWORK.environment}; ` +
        `livemode='${livemode}' requires a ${wantsMainnet ? "mainnet" : "testnet"} deployment. ` +
        `Set NEXT_PUBLIC_NETWORK accordingly.`,
    );
  }
  return NETWORK;
}
