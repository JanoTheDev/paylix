import { z } from "zod/v4";
import { dateSchema, metadataSchema, uuidSchema } from "./shared";

export const createPaymentLinkSchema = z.object({
  productId: uuidSchema,
  name: z.string().min(1).max(100),
  customerId: z.string().optional(),
  networkKey: z.string().optional(),
  tokenSymbol: z.string().optional(),
  maxRedemptions: z.number().int().min(1).optional(),
  metadata: metadataSchema.optional(),
});

export const updatePaymentLinkSchema = z.object({
  name: z.string().min(1).max(100).optional(),
  maxRedemptions: z.number().int().min(1).nullable().optional(),
  isActive: z.boolean().optional(),
  metadata: metadataSchema.optional(),
});

export const paymentLinkSchema = z.object({
  id: uuidSchema,
  url: z.string(),
  productId: uuidSchema,
  name: z.string(),
  customerId: z.string().nullable(),
  networkKey: z.string().nullable(),
  tokenSymbol: z.string().nullable(),
  isActive: z.boolean(),
  maxRedemptions: z.number().int().nullable(),
  redemptionCount: z.number().int(),
  metadata: metadataSchema.nullable(),
  createdAt: dateSchema,
});
