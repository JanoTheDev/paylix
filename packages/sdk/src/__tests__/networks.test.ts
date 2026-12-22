import { NETWORKS as REGISTRY } from "@paylix/config/networks";
import { describe, expect, it } from "vitest";
import { NETWORKS } from "../networks";

describe("NETWORKS", () => {
  it("offers exactly the networks the server has", () => {
    const available = Object.keys(NETWORKS).filter(
      (key) => NETWORKS[key as keyof typeof NETWORKS].available,
    );
    const evm = Object.values(REGISTRY).filter((n) => n.chainId > 0).map((n) => n.key);
    expect(available.sort()).toEqual(evm.sort());
  });

  it("agrees with the server on chain ids and USDC", () => {
    for (const net of Object.values(REGISTRY)) {
      const mine = NETWORKS[net.key as keyof typeof NETWORKS];
      if (!mine?.available) continue;
      expect(mine.chainId, net.key).toBe(net.chainId);
      const usdc = (net.tokens as Record<string, { address: string | null }>).USDC?.address;
      if (mine.usdcAddress) expect(mine.usdcAddress.toLowerCase(), net.key).toBe(usdc?.toLowerCase());
    }
  });
});
