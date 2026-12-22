import { request } from "./request";
import type { PaylixConfig, RequestConfig } from "./types";

export interface FaucetParams {
  /** Address to mint mock USDC to. */
  address: string;
  /**
   * **Whole test USDC, not cents**: `50` mints 50 USDC. At most 1000, which is
   * also the default.
   */
  amount?: number;
}

export interface FaucetResult {
  success: true;
  txHash: string;
  /** Whole test USDC minted. */
  amountMinted: number;
}

/**
 * Mints mock USDC on a testnet deployment. Rejected with 400 outside test
 * mode — there is no mainnet equivalent.
 */
export async function faucet(
  config: PaylixConfig,
  req: FaucetParams,
  options?: RequestConfig,
): Promise<FaucetResult> {
  return request<FaucetResult>(config, "POST", "/api/test/faucet", {
    body: req,
    idempotencyKey: options?.idempotencyKey,
  });
}
