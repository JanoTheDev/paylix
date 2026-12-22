/**
 * The one gate for networks that are not available yet.
 *
 * Solana, Bitcoin and Litecoin have database columns and code in the
 * repository, but none of them works from checkout to invoice: a buyer could
 * send real coins and nothing would be recorded. Every route and page that
 * names a network asks here first.
 */
const UNAVAILABLE_NETWORK_KEYS: readonly string[] = [
  "solana",
  "solana-devnet",
  "bitcoin",
  "bitcoin-testnet",
  "litecoin",
  "litecoin-testnet",
];

export function isUnavailableNetwork(
  networkKey: string | null | undefined,
): boolean {
  return !!networkKey && UNAVAILABLE_NETWORK_KEYS.includes(networkKey);
}

export const UNAVAILABLE_NETWORK_MESSAGE =
  "Solana, Bitcoin and Litecoin are not available yet.";

// Older names, used until every caller has moved to the two above.
export const isUtxoNetwork = isUnavailableNetwork;
export const UTXO_PAYMENTS_ENABLED: boolean = false;
export const UTXO_BUYER_NOTICE = UNAVAILABLE_NETWORK_MESSAGE;
export const UTXO_MERCHANT_NOTICE = UNAVAILABLE_NETWORK_MESSAGE;
