import { z } from "zod/v4";
import { baseUnitsSchema, dateSchema, uuidSchema } from "./shared";

const baseUnits = z
  .string()
  .regex(/^\d+$/, "must be an integer string in the token's smallest unit")
  .max(40)
  .describe(baseUnitsSchema.description ?? "");

const line = z.object({
  description: z.string().trim().min(1).max(200),
  quantity: z.number().int().min(1).max(100_000),
  unitAmount: baseUnits,
});

export const createPaymentRequestSchema = z
  .object({
    customerId: z.string().min(1).optional(),
    recipientName: z.string().trim().max(200).optional(),
    recipientEmail: z.string().trim().email().max(254).optional(),
    lines: z.array(line).min(1).max(50),
    networkKey: z.string().min(1),
    tokenSymbol: z.string().min(1),
    taxRateBps: z.number().int().min(0).max(10000).optional(),
    taxLabel: z.string().max(64).optional(),
    note: z.string().max(2000).optional(),
    dueAt: dateSchema.optional(),
    remindersEnabled: z.boolean().optional(),
    sendEmail: z.boolean().optional(),
  })
  .refine((d) => !!d.customerId || !!d.recipientEmail, {
    message: "customerId or recipientEmail is required",
  });

export const paymentRequestSchema = z.object({
  id: uuidSchema,
  status: z.enum(["open", "paid", "void"]),
  // Only in the answer to a create: the link itself is not stored.
  url: z.string().optional(),
  customerId: z.string().nullable(),
  recipientName: z.string().nullable(),
  recipientEmail: z.string().nullable(),
  lines: z.array(line),
  subtotalAmount: baseUnitsSchema,
  taxAmount: baseUnitsSchema.nullable(),
  taxRateBps: z.number().int().nullable(),
  taxLabel: z.string().nullable(),
  amount: baseUnitsSchema,
  networkKey: z.string(),
  tokenSymbol: z.string(),
  note: z.string().nullable(),
  dueAt: dateSchema.nullable(),
  remindersEnabled: z.boolean(),
  paymentId: uuidSchema.nullable(),
  livemode: z.boolean(),
  sentAt: dateSchema.nullable(),
  paidAt: dateSchema.nullable(),
  voidedAt: dateSchema.nullable(),
  createdAt: dateSchema,
});
