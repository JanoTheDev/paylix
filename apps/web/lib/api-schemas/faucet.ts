import { z } from "zod/v4";
import { evmAddressSchema } from "./shared";

export const faucetSchema = z.object({
  address: evmAddressSchema,
  amount: z
    .number()
    .int()
    .min(1)
    .max(1000)
    .optional()
    .describe("Whole test USDC, not cents: 50 is 50 USDC. 1000 when left out."),
});

export const faucetResultSchema = z.object({
  success: z.literal(true),
  txHash: z.string(),
  amountMinted: z.number().int().describe("Whole test USDC, not cents."),
});
