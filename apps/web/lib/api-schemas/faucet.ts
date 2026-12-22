import { z } from "zod/v4";
import { evmAddressSchema } from "./shared";

export const faucetSchema = z.object({
  address: evmAddressSchema,
  // Whole test USDC, not cents: 1000 is 1,000 USDC, which is also the default.
  amount: z.number().int().min(1).max(100_000).optional(),
});

export const faucetResultSchema = z.object({
  success: z.literal(true),
  txHash: z.string(),
  amountMinted: z.number().int(),
});
