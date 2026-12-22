import { z } from "zod/v4";

/**
 * Bodies and answers of the public API, one file per resource. The OpenAPI file
 * is built from them. A route should check its body with the schema here, so
 * that what is documented is what is accepted.
 */

export const metadataSchema = z.record(z.string(), z.string());
export const uuidSchema = z.string().uuid();
export const dateSchema = z.string().datetime();
/** Every amount that is not in cents. The file's readers see the description. */
export const baseUnitsSchema = z
  .string()
  .describe(
    'Whole number in the token\'s smallest unit, not cents: "10000000" is 10 USDC where USDC has 6 decimals; on BNB it has 18.',
  );
export const evmAddressSchema = z
  .string()
  .trim()
  .regex(/^0x[0-9a-fA-F]{40}$/, "must be a valid Ethereum address");
export const evmTxHashSchema = z
  .string()
  .regex(/^0x[0-9a-fA-F]{64}$/, "invalid tx hash")
  .toLowerCase();

/** The customer as shown inside payments and subscriptions. `id` is the merchant's own id. */
export const customerInfoSchema = z.object({
  id: z.string(),
  email: z.string().nullable(),
  firstName: z.string().nullable(),
  lastName: z.string().nullable(),
  walletAddress: z.string().nullable(),
});

export const successSchema = z.object({ success: z.literal(true) });
export const okSchema = z.object({ ok: z.literal(true) });
