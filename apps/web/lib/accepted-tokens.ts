import { createPublicClient, http, type Chain } from "viem";

const CACHE_TTL_MS = 5 * 60_000;
const accepted = new Map<string, number>();

const ACCEPTED_TOKENS_ABI = [
  {
    name: "acceptedTokens",
    type: "function",
    stateMutability: "view",
    inputs: [{ name: "", type: "address" }],
    outputs: [{ name: "", type: "bool" }],
  },
] as const;

/**
 * Does the contract take this token? Only a yes is remembered, so a token the
 * operator just allowed works at once. Throws when the chain cannot be read.
 */
export async function isTokenAccepted(args: {
  contractAddress: `0x${string}`;
  token: `0x${string}`;
  chain: Chain;
  rpcUrl: string;
}): Promise<boolean> {
  const key = `${args.chain.id}:${args.contractAddress}:${args.token}`.toLowerCase();
  if ((accepted.get(key) ?? 0) > Date.now()) return true;

  const client = createPublicClient({ chain: args.chain, transport: http(args.rpcUrl) });
  const ok = await client.readContract({
    address: args.contractAddress,
    abi: ACCEPTED_TOKENS_ABI,
    functionName: "acceptedTokens",
    args: [args.token],
  });
  if (ok) accepted.set(key, Date.now() + CACHE_TTL_MS);
  return ok;
}
