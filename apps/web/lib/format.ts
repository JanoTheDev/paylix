import type { NetworkKey } from "@paylix/config/networks";
import { fromNativeUnits } from "./amounts";

/** Whole cents as dollars: `1000` is "$10.00". */
export function formatAmount(cents: number): string;
/** A token's smallest units with its symbol: "1,234.50 USDC". */
export function formatAmount(
  baseUnits: bigint | string,
  token: { decimals: number; symbol: string },
): string;
export function formatAmount(
  amount: number | bigint | string,
  token?: { decimals: number; symbol: string },
): string {
  if (token) return formatTokenAmount(BigInt(amount), token);
  const dollars = Number(amount) / 100;
  const abs = Math.abs(dollars);
  const formatted = abs.toLocaleString("en-US", {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  });
  return `${dollars < 0 ? "-" : ""}$${formatted}`;
}

function formatTokenAmount(
  amount: bigint,
  token: { decimals: number; symbol: string },
): string {
  const sign = amount < 0n ? "-" : "";
  const plain = fromNativeUnits(amount < 0n ? -amount : amount, token.decimals);
  const [whole, fraction = ""] = plain.split(".");
  const grouped = whole.replace(/\B(?=(\d{3})+$)/g, ",");
  return `${sign}${grouped}.${fraction.padEnd(2, "0")} ${token.symbol}`;
}

// Always UTC: the server and the browser must print the same text, and a
// merchant and a buyer in other time zones must read the same day.
const DATE = new Intl.DateTimeFormat("en-US", {
  month: "short",
  day: "numeric",
  year: "numeric",
  timeZone: "UTC",
});
// 24 hours: browsers disagree about the kind of space before "AM".
const TIME = new Intl.DateTimeFormat("en-US", {
  hour: "2-digit",
  minute: "2-digit",
  hourCycle: "h23",
  timeZone: "UTC",
});

export function formatDate(date: Date | string): string {
  return DATE.format(new Date(date));
}

export function formatDateTime(date: Date | string): string {
  const d = new Date(date);
  return `${DATE.format(d)}, ${TIME.format(d)} UTC`;
}

export function truncateAddress(value: string): string {
  if (value.length <= 12) return value;
  return `${value.slice(0, 6)}…${value.slice(-4)}`;
}

export function truncateHash(value: string): string {
  if (value.length <= 12) return value;
  return `${value.slice(0, 6)}…${value.slice(-4)}`;
}

// Written out here because the registry brings 20 KB of chain definitions into
// every page. format.test.ts compares the two.
const EXPLORERS: Record<NetworkKey, string> = {
  ethereum: "https://etherscan.io",
  base: "https://basescan.org",
  arbitrum: "https://arbiscan.io",
  optimism: "https://optimistic.etherscan.io",
  polygon: "https://polygonscan.com",
  bnb: "https://bscscan.com",
  avalanche: "https://snowtrace.io",
  "ethereum-sepolia": "https://sepolia.etherscan.io",
  "base-sepolia": "https://sepolia.basescan.org",
  "arbitrum-sepolia": "https://sepolia.arbiscan.io",
  "op-sepolia": "https://sepolia-optimism.etherscan.io",
  "polygon-amoy": "https://amoy.polygonscan.com",
  "bnb-testnet": "https://testnet.bscscan.com",
  "avalanche-fuji": "https://testnet.snowtrace.io",
};

/**
 * The block explorer page of a transaction or address, or null when the network
 * is unknown. There is no default: a link to the wrong chain shows nothing.
 */
export function explorerUrl(
  networkKey: string | null | undefined,
  kind: "tx" | "address",
  value: string,
): string | null {
  if (!networkKey || !Object.hasOwn(EXPLORERS, networkKey)) return null;
  return `${EXPLORERS[networkKey as NetworkKey]}/${kind}/${encodeURIComponent(value)}`;
}
