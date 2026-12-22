import { z } from "zod/v4";
import { dateSchema, uuidSchema } from "./shared";

export const createCouponSchema = z
  .object({
    code: z.string().min(2).max(40),
    type: z.enum(["percent", "fixed"]),
    percentOff: z.number().int().min(1).max(100).optional(),
    amountOffCents: z.number().int().min(1).optional(),
    duration: z.enum(["once", "forever", "repeating"]),
    durationInCycles: z.number().int().min(1).max(120).optional(),
    maxRedemptions: z.number().int().min(1).optional(),
    redeemBy: dateSchema.optional(),
    firstTimeCustomerOnly: z.boolean().optional(),
  })
  .refine((v) => (v.type === "percent" ? !!v.percentOff : !!v.amountOffCents), {
    message: "percent coupons need percentOff; fixed coupons need amountOffCents",
  })
  .refine((v) => v.duration !== "repeating" || !!v.durationInCycles, {
    message: "repeating duration requires durationInCycles",
  });

export const couponSchema = z.object({
  id: uuidSchema,
  code: z.string(),
  type: z.enum(["percent", "fixed"]),
  percentOff: z.number().int().nullable(),
  amountOffCents: z.number().int().nullable(),
  duration: z.enum(["once", "forever", "repeating"]),
  durationInCycles: z.number().int().nullable(),
  maxRedemptions: z.number().int().nullable(),
  redemptionCount: z.number().int(),
  redeemBy: dateSchema.nullable(),
  firstTimeCustomerOnly: z.boolean(),
  isActive: z.boolean(),
  createdAt: dateSchema,
  updatedAt: dateSchema,
});
