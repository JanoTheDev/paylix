import { NETWORKS } from "@paylix/config/networks";
import { afterEach, describe, it, expect } from "vitest";
import {
  formatAmount,
  formatDate,
  formatDateTime,
  truncateAddress,
  truncateHash,
  explorerUrl,
} from "./format";

describe("formatAmount", () => {
  it("formats cents as dollar string with two decimals", () => {
    expect(formatAmount(1000)).toBe("$10.00");
    expect(formatAmount(0)).toBe("$0.00");
    expect(formatAmount(1)).toBe("$0.01");
    expect(formatAmount(1234567)).toBe("$12,345.67");
  });
  it("handles negative values", () => {
    expect(formatAmount(-500)).toBe("-$5.00");
  });
  it("formats a token's smallest units without losing digits", () => {
    const usdc = { decimals: 6, symbol: "USDC" };
    expect(formatAmount(1_234_500_000n, usdc)).toBe("1,234.50 USDC");
    expect(formatAmount(0n, usdc)).toBe("0.00 USDC");
    expect(formatAmount("-1", usdc)).toBe("-0.000001 USDC");
    expect(
      formatAmount("1234567000000000000000001", { decimals: 18, symbol: "DAI" }),
    ).toBe("1,234,567.000000000000000001 DAI");
  });
});

describe("dates", () => {
  const zone = process.env.TZ;
  afterEach(() => {
    if (zone === undefined) delete process.env.TZ;
    else process.env.TZ = zone;
  });
  it.each(["UTC", "America/Los_Angeles", "Pacific/Auckland"])(
    "prints the same text when the machine is in %s",
    (tz) => {
      process.env.TZ = tz;
      expect(formatDate("2026-01-01T00:30:00Z")).toBe("Jan 1, 2026");
      expect(formatDateTime(new Date("2026-01-01T00:30:00Z"))).toBe(
        "Jan 1, 2026, 00:30 UTC",
      );
    },
  );
});

describe("truncateAddress", () => {
  it("truncates 42-char addresses to 6…4", () => {
    expect(truncateAddress("0x1234567890abcdef1234567890abcdef12345678")).toBe(
      "0x1234…5678",
    );
  });
  it("returns short strings unchanged", () => {
    expect(truncateAddress("0x1234")).toBe("0x1234");
  });
});

describe("truncateHash", () => {
  it("truncates 66-char hashes to 6…4", () => {
    const hash = "0x" + "a".repeat(64);
    expect(truncateHash(hash)).toBe("0xaaaa…aaaa");
  });
});

describe("explorerUrl", () => {
  it("knows the explorer of every network", () => {
    for (const [key, network] of Object.entries(NETWORKS)) {
      expect(explorerUrl(key, "tx", "0x1")).toBe(`${network.blockExplorer}/tx/0x1`);
    }
  });

  it("links to the explorer of the network the transaction is on", () => {
    expect(explorerUrl("base", "tx", "0xabc")).toBe("https://basescan.org/tx/0xabc");
    expect(explorerUrl("base-sepolia", "address", "0xabc")).toBe(
      "https://sepolia.basescan.org/address/0xabc",
    );
  });
  it("gives no link for an unknown network", () => {
    expect(explorerUrl(undefined, "tx", "0xabc")).toBeNull();
    expect(explorerUrl("bitcoin", "tx", "abc")).toBeNull();
    expect(explorerUrl("toString", "tx", "abc")).toBeNull();
  });
});
