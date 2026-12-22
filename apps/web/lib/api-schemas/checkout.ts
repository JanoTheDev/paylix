import { z } from "zod/v4";
import { dateSchema, metadataSchema, uuidSchema } from "./shared";

export const createCheckoutSchema = z.object({
  productId: uuidSchema,
  customerId: z.string().optional(),
  successUrl: z.string().url().optional(),
  cancelUrl: z.string().url().optional(),
  type: z.enum(["one_time", "subscription"]).optional(),
  metadata: metadataSchema.optional(),
  networkKey: z.string().optional(),
  tokenSymbol: z.string().optional(),
  quantity: z.number().int().min(1).optional(),
});

export const createCheckoutResultSchema = z.object({
  checkoutUrl: z.string(),
  checkoutId: uuidSchema,
  trialEndsAt: dateSchema.nullish(),
});

export const checkoutSchema = z.object({
  id: uuidSchema,
  status: z.enum([
    "awaiting_currency",
    "active",
    "viewed",
    "relaying",
    "abandoned",
    "completed",
    "expired",
  ]),
  type: z.enum(["one_time", "subscription"]),
  productId: uuidSchema,
  customerId: z.string().nullable(),
  // Smallest unit of the token, as a string so no digit is lost.
  amount: z.string().nullable(),
  subtotalAmount: z.string().nullable(),
  taxAmount: z.string().nullable(),
  networkKey: z.string().nullable(),
  tokenSymbol: z.string().nullable(),
  paymentId: uuidSchema.nullable(),
  subscriptionId: uuidSchema.nullable(),
  metadata: metadataSchema,
  expiresAt: dateSchema,
  livemode: z.boolean(),
});

export const applyCouponSchema = z.object({
  code: z.string().trim().min(2).max(40),
});

export const applyCouponResultSchema = z.object({
  ok: z.literal(true),
  couponId: uuidSchema,
  code: z.string(),
  type: z.enum(["percent", "fixed"]),
  percentOff: z.number().int().nullable(),
  amountOffCents: z.number().int().nullable(),
  duration: z.enum(["once", "forever", "repeating"]),
  durationInCycles: z.number().int().nullable(),
  discountCents: z.number().int(),
  subtotalAmount: z.string(),
  amount: z.string(),
});
