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

/** What can still be changed while the bill is open. */
const editable = {
  recipientName: z.string().trim().max(200).optional(),
  recipientEmail: z.string().trim().email().max(254).optional(),
  taxRateBps: z.number().int().min(0).max(10000).optional(),
  taxLabel: z.string().max(64).optional(),
  note: z.string().max(2000).optional(),
  dueAt: dateSchema.optional(),
  remindersEnabled: z.boolean().optional(),
};

export const createPaymentRequestSchema = z
  .object({
    customerId: z.string().min(1).optional(),
    ...editable,
    lines: z.array(line).min(1).max(50),
    networkKey: z.string().min(1),
    tokenSymbol: z.string().min(1),
    sendEmail: z.boolean().optional(),
  })
  .refine((d) => !!d.customerId || !!d.recipientEmail, {
    message: "customerId or recipientEmail is required",
  });

/** The dashboard's edit. Null empties a field; one left out stays as it is. */
export const updatePaymentRequestSchema = z.object({
  recipientName: editable.recipientName.nullable(),
  recipientEmail: editable.recipientEmail.nullable(),
  taxRateBps: editable.taxRateBps.nullable(),
  taxLabel: editable.taxLabel.nullable(),
  note: editable.note.nullable(),
  dueAt: editable.dueAt.nullable(),
  remindersEnabled: editable.remindersEnabled,
  lines: z.array(line).min(1).max(50).optional(),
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
