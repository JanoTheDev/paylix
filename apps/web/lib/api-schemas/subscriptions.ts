import { z } from "zod/v4";
import {
  customerInfoSchema,
  dateSchema,
  evmAddressSchema,
  metadataSchema,
  uuidSchema,
} from "./shared";

export const subscriptionStatusSchema = z.enum([
  "active",
  "paused",
  "past_due",
  "cancelled",
  "expired",
  "trialing",
  "trial_conversion_failed",
]);

export const giftSubscriptionSchema = z.object({
  productId: uuidSchema,
  customerId: z.string().min(1),
  expiresAt: dateSchema.optional(),
  metadata: metadataSchema.optional(),
});

export const cancelSubscriptionSchema = z.object({
  when: z.enum(["immediate", "period_end"]).optional(),
});

export const extendTrialSchema = z.object({
  days: z.number().int().min(1).max(365),
});

export const rescheduleSchema = z.object({ nextChargeDate: dateSchema });

const returnUrls = {
  successUrl: z.string().url().optional(),
  cancelUrl: z.string().url().optional(),
};

export const changePlanSchema = z.object({
  productId: uuidSchema,
  networkKey: z.string().optional(),
  tokenSymbol: z.string().optional(),
  ...returnUrls,
});

export const updateWalletSchema = z.object({
  newWallet: evmAddressSchema,
  ...returnUrls,
});

export const subscriptionSchema = z.object({
  id: uuidSchema,
  status: subscriptionStatusSchema,
  subscriberAddress: z.string(),
  networkKey: z.string(),
  tokenSymbol: z.string(),
  onChainId: z.string().nullable(),
  intervalSeconds: z.number().int().nullable(),
  nextChargeDate: dateSchema.nullable(),
  trialEndsAt: dateSchema.nullable(),
  pausedAt: dateSchema.nullable(),
  productId: uuidSchema,
  productName: z.string(),
  metadata: metadataSchema,
  livemode: z.boolean(),
  createdAt: dateSchema,
  customer: customerInfoSchema,
});

export const giftedSubscriptionSchema = z.object({
  id: uuidSchema,
  productId: uuidSchema,
  customerId: uuidSchema,
  status: subscriptionStatusSchema,
  isGift: z.boolean(),
  giftExpiresAt: dateSchema.nullable(),
  createdAt: dateSchema,
});

export const cancelScheduledResultSchema = z.object({
  success: z.literal(true),
  cancelAtPeriodEnd: z.literal(true),
  cancelAt: dateSchema,
});
export const cancelResultSchema = z.object({ txHash: z.string().nullish() });
export const extendTrialResultSchema = z.object({
  success: z.literal(true),
  trialEndsAt: dateSchema,
});
export const rescheduleResultSchema = z.object({
  success: z.literal(true),
  nextChargeDate: dateSchema,
});
export const compChargeResultSchema = z.object({
  success: z.literal(true),
  paymentId: uuidSchema,
  nextChargeDate: dateSchema,
});
