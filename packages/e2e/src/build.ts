import fs from "node:fs";
import { type Contracts, contracts, LIVE, TEST } from "./contracts";
import { APP_URL, appSources, webBuild } from "./snapshot";
import type { NetworkKey } from "@paylix/config/networks";

export function publicEnv(built: Contracts, network: NetworkKey = LIVE) {
  return {
    NEXT_PUBLIC_NETWORK: network,
    NEXT_PUBLIC_APP_URL: APP_URL,
    NEXT_PUBLIC_WALLETCONNECT_PROJECT_ID: "00000000000000000000000000000000",
    NEXT_PUBLIC_MOCK_USDC_ADDRESS: built.chains.find((c) => c.networkKey === TEST)!.tokens.USDC,
  };
}

type Build = { built: Contracts; app: string; web: string; publicEnv: Record<string, string> };

/** Everything a lab runs, built or taken from an earlier run. */
export async function buildAll(network?: NetworkKey): Promise<Build> {
  if (process.env.LAB_BUILD && !network) return JSON.parse(fs.readFileSync(process.env.LAB_BUILD, "utf8"));
  const [built, app] = await Promise.all([contracts(), appSources()]);
  const env = publicEnv(built, network);
  return { built, app, publicEnv: env, web: await webBuild(env) };
}
