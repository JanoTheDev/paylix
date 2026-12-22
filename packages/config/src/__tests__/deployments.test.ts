import { describe, it, expect } from "vitest";
import { parseDeployments, paymentVaultsOf, subscriptionManagersOf } from "../deployments";

describe("parseDeployments", () => {
  it("returns a single test deployment when only base-sepolia env vars are set", () => {
    const result = parseDeployments({
      BASE_SEPOLIA_RPC_URL: "https://sepolia.base.example",
      BASE_SEPOLIA_PAYMENT_VAULT: "0x1111111111111111111111111111111111111111",
      BASE_SEPOLIA_SUBSCRIPTION_MANAGER: "0x2222222222222222222222222222222222222222",
    });
    expect(result).toHaveLength(1);
    expect(result[0].networkKey).toBe("base-sepolia");
    expect(result[0].livemode).toBe(false);
    expect(result[0].rpcUrl).toBe("https://sepolia.base.example");
    expect(result[0].paymentVault).toBe("0x1111111111111111111111111111111111111111");
    expect(result[0].subscriptionManager).toBe("0x2222222222222222222222222222222222222222");
  });

  it("returns a single live deployment when only base mainnet env vars are set", () => {
    const result = parseDeployments({
      BASE_RPC_URL: "https://base.example",
      BASE_PAYMENT_VAULT: "0x3333333333333333333333333333333333333333",
      BASE_SUBSCRIPTION_MANAGER: "0x4444444444444444444444444444444444444444",
    });
    expect(result).toHaveLength(1);
    expect(result[0].networkKey).toBe("base");
    expect(result[0].livemode).toBe(true);
  });

  it("returns both when base testnet + mainnet env vars are present", () => {
    const result = parseDeployments({
      BASE_SEPOLIA_RPC_URL: "https://sepolia.base.example",
      BASE_SEPOLIA_PAYMENT_VAULT: "0x1111111111111111111111111111111111111111",
      BASE_SEPOLIA_SUBSCRIPTION_MANAGER: "0x2222222222222222222222222222222222222222",
      BASE_RPC_URL: "https://base.example",
      BASE_PAYMENT_VAULT: "0x3333333333333333333333333333333333333333",
      BASE_SUBSCRIPTION_MANAGER: "0x4444444444444444444444444444444444444444",
    });
    expect(result).toHaveLength(2);
    const modes = result.map((d) => d.livemode).sort();
    expect(modes).toEqual([false, true]);
  });

  it("throws when zero deployments can be constructed", () => {
    expect(() => parseDeployments({})).toThrow(/no deployments/i);
  });

  it("throws when mainnet env vars are partially set", () => {
    expect(() =>
      parseDeployments({
        BASE_RPC_URL: "https://base.example",
        BASE_PAYMENT_VAULT: "0x3333333333333333333333333333333333333333",
        // missing BASE_SUBSCRIPTION_MANAGER
      }),
    ).toThrow(/BASE_SUBSCRIPTION_MANAGER/);
  });

  it("parses Arbitrum One (ARBITRUM_* env prefix, hyphenless key)", () => {
    const result = parseDeployments({
      ARBITRUM_RPC_URL: "https://arb1.arbitrum.example",
      ARBITRUM_PAYMENT_VAULT: "0x5555555555555555555555555555555555555555",
      ARBITRUM_SUBSCRIPTION_MANAGER: "0x6666666666666666666666666666666666666666",
    });
    expect(result).toHaveLength(1);
    expect(result[0].networkKey).toBe("arbitrum");
    expect(result[0].livemode).toBe(true);
  });

  it("parses Polygon Amoy (POLYGON_AMOY_* env prefix, hyphenated key)", () => {
    const result = parseDeployments({
      POLYGON_AMOY_RPC_URL: "https://rpc-amoy.polygon.example",
      POLYGON_AMOY_PAYMENT_VAULT: "0x7777777777777777777777777777777777777777",
      POLYGON_AMOY_SUBSCRIPTION_MANAGER: "0x8888888888888888888888888888888888888888",
    });
    expect(result).toHaveLength(1);
    expect(result[0].networkKey).toBe("polygon-amoy");
    expect(result[0].livemode).toBe(false);
  });

  it("parses multiple chains simultaneously", () => {
    const result = parseDeployments({
      BASE_SEPOLIA_RPC_URL: "https://sepolia.base.example",
      BASE_SEPOLIA_PAYMENT_VAULT: "0x1111111111111111111111111111111111111111",
      BASE_SEPOLIA_SUBSCRIPTION_MANAGER: "0x2222222222222222222222222222222222222222",
      ARBITRUM_SEPOLIA_RPC_URL: "https://sepolia-rollup.arbitrum.example",
      ARBITRUM_SEPOLIA_PAYMENT_VAULT: "0x9999999999999999999999999999999999999999",
      ARBITRUM_SEPOLIA_SUBSCRIPTION_MANAGER: "0xAaAaAaAaAaAaAaAaAaAaAaAaAaAaAaAaAaAaAaAa",
      OP_SEPOLIA_RPC_URL: "https://sepolia.optimism.example",
      OP_SEPOLIA_PAYMENT_VAULT: "0xBbBbBbBbBbBbBbBbBbBbBbBbBbBbBbBbBbBbBbBb",
      OP_SEPOLIA_SUBSCRIPTION_MANAGER: "0xCcCcCcCcCcCcCcCcCcCcCcCcCcCcCcCcCcCcCcCc",
    });
    expect(result).toHaveLength(3);
    const keys = result.map((d) => d.networkKey).sort();
    expect(keys).toEqual(["arbitrum-sepolia", "base-sepolia", "op-sepolia"]);
    for (const d of result) expect(d.livemode).toBe(false);
  });

  const SEPOLIA = {
    BASE_SEPOLIA_RPC_URL: "https://sepolia.base.example",
    BASE_SEPOLIA_PAYMENT_VAULT: "0x1111111111111111111111111111111111111111",
    BASE_SEPOLIA_SUBSCRIPTION_MANAGER: "0x2222222222222222222222222222222222222222",
  };

  it("lists old payment contracts beside the current one", () => {
    const old = "0x3333333333333333333333333333333333333333";
    const parse = (value: string) =>
      parseDeployments({ ...SEPOLIA, BASE_SEPOLIA_RETIRED_PAYMENT_VAULTS: value })[0];
    expect(paymentVaultsOf(parse(`${old}, ${SEPOLIA.BASE_SEPOLIA_PAYMENT_VAULT}`))).toEqual([
      SEPOLIA.BASE_SEPOLIA_PAYMENT_VAULT,
      old,
    ]);
    expect(() => parse("0x12")).toThrow("BASE_SEPOLIA_RETIRED_PAYMENT_VAULTS");
  });

  const ZERO = "0x0000000000000000000000000000000000000000";

  it.each([
    ["zero", ZERO],
    ["empty", ""],
    ["a placeholder", "0xYOUR_CONTRACT"],
    ["dots", "0x..."],
  ])("skips a group whose contracts are %s", (_name, address) => {
    const result = parseDeployments({
      ...SEPOLIA,
      BASE_RPC_URL: "https://base-mainnet.example/v2/YOUR_KEY",
      BASE_PAYMENT_VAULT: address,
      BASE_SUBSCRIPTION_MANAGER: address,
    });
    expect(result.map((d) => d.networkKey)).toEqual(["base-sepolia"]);
  });

  it("refuses a group with one real and one zero contract", () => {
    expect(() =>
      parseDeployments({ ...SEPOLIA, BASE_SEPOLIA_SUBSCRIPTION_MANAGER: ZERO }),
    ).toThrow(/BASE_SEPOLIA_SUBSCRIPTION_MANAGER/);
  });

  it("refuses contracts without an RPC address", () => {
    expect(() => parseDeployments({ ...SEPOLIA, BASE_SEPOLIA_RPC_URL: "" })).toThrow(
      /BASE_SEPOLIA_RPC_URL/,
    );
  });

  it("keeps retired subscription contracts next to the current one", () => {
    const old = "0x3333333333333333333333333333333333333333";
    const [deployment] = parseDeployments({
      ...SEPOLIA,
      BASE_SEPOLIA_RETIRED_SUBSCRIPTION_MANAGERS: ` ${old} , ${SEPOLIA.BASE_SEPOLIA_SUBSCRIPTION_MANAGER},`,
    });
    expect(subscriptionManagersOf(deployment)).toEqual([
      SEPOLIA.BASE_SEPOLIA_SUBSCRIPTION_MANAGER,
      old,
    ]);
    expect(() =>
      parseDeployments({ ...SEPOLIA, BASE_SEPOLIA_RETIRED_SUBSCRIPTION_MANAGERS: "0x12" }),
    ).toThrow(/RETIRED_SUBSCRIPTION_MANAGERS/);
  });
});
