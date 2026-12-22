import { z } from "zod/v4";
import { baseUnitsSchema, dateSchema, metadataSchema, uuidSchema } from "./shared";

/** Beyond any real token supply. */
const PRICE_AMOUNT_MAX_DIGITS = 40;

export const priceInputSchema = z.object({
  networkKey: z.string().min(1).max(64),
  tokenSymbol: z.string().min(1).max(32),
  // Smallest unit of the token: "10000000" is 10 USDC on most networks.
  amount: z
    .string()
    .regex(/^\d+$/, "price amount must be a non-negative integer string")
    .max(PRICE_AMOUNT_MAX_DIGITS, "price amount is out of range")
    .refine((v) => !/^0*$/.test(v), "price amount must be greater than zero")
    .describe(baseUnitsSchema.description ?? ""),
});

const billingInterval = z.enum([
  "minutely",
  "weekly",
  "biweekly",
  "monthly",
  "quarterly",
  "yearly",
]);
const productType = z.enum(["one_time", "subscription"]);
const checkoutFields = z.object({
  firstName: z.boolean().optional(),
  lastName: z.boolean().optional(),
  email: z.boolean().optional(),
  phone: z.boolean().optional(),
});

const optionalFields = {
  metadata: metadataSchema.optional(),
  checkoutFields: checkoutFields.optional(),
  taxRateBps: z.number().int().min(0).max(10000).nullish(),
  taxLabel: z.string().max(64).nullish(),
  reverseChargeEligible: z.boolean().optional(),
  trialDays: z.number().int().min(0).max(365).nullish(),
  trialMinutes: z.number().int().min(0).max(60 * 24).nullish(),
  allowQuantity: z.boolean().optional(),
  minQuantity: z.number().int().min(1).max(1_000_000).optional(),
  maxQuantity: z.number().int().min(1).max(1_000_000).nullish(),
};

export const createProductSchema = z
  .object({
    name: z.string().min(1).max(100),
    description: z.string().optional(),
    type: productType,
    billingInterval: billingInterval.optional(),
    prices: z.array(priceInputSchema).min(1, "At least one price is required").max(100),
    ...optionalFields,
  })
  .refine((d) => d.type !== "subscription" || !!d.billingInterval, {
    message: "billingInterval is required for subscription products",
    path: ["billingInterval"],
  });

export const updateProductSchema = z.object({
  name: z.string().min(1).max(100).optional(),
  description: z.string().optional(),
  type: productType.optional(),
  billingInterval: billingInterval.nullish(),
  prices: z.array(priceInputSchema).max(100).optional(),
  ...optionalFields,
});

export const productSchema = z.object({
  id: uuidSchema,
  organizationId: z.string(),
  name: z.string(),
  description: z.string().nullable(),
  type: productType,
  billingInterval: billingInterval.nullable(),
  trialDays: z.number().int().nullable(),
  trialMinutes: z.number().int().nullable(),
  allowQuantity: z.boolean(),
  minQuantity: z.number().int(),
  maxQuantity: z.number().int().nullable(),
  isActive: z.boolean(),
  taxRateBps: z.number().int().nullable(),
  taxLabel: z.string().nullable(),
  reverseChargeEligible: z.boolean(),
  checkoutFields,
  metadata: metadataSchema,
  createdAt: dateSchema,
  // Not part of the answer to a create or update.
  prices: z
    .array(
      z.object({
        id: uuidSchema,
        productId: uuidSchema,
        networkKey: z.string(),
        tokenSymbol: z.string(),
        amount: baseUnitsSchema,
        isActive: z.boolean(),
      }),
    )
    .optional(),
});
