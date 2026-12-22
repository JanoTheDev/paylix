import { z } from "zod/v4";
import {
  customerInfoSchema,
  dateSchema,
  evmTxHashSchema,
  metadataSchema,
  uuidSchema,
} from "./shared";

export const paymentStatusSchema = z.enum(["pending", "confirmed", "failed"]);
export const refundRequestStatusSchema = z.enum([
  "pending",
  "approved",
  "declined",
  "expired",
]);

export const refundPaymentSchema = z.object({
  amount: z.number().int().min(1),
  reason: z.string().max(500).optional(),
  txHash: evmTxHashSchema,
});

// One payment read by id.
export const paymentVerificationSchema = z.object({
  verified: z.boolean(),
  id: uuidSchema,
  amount: z.number().int(),
  fee: z.number().int(),
  txHash: z.string().nullable(),
  chain: z.string(),
  token: z.string(),
  fromAddress: z.string().nullable(),
  toAddress: z.string().nullable(),
  refundedCents: z.number().int(),
  createdAt: dateSchema,
  customerId: z.string(),
  productId: uuidSchema,
  status: paymentStatusSchema,
  metadata: metadataSchema,
  livemode: z.boolean(),
});

// A row of the payment list.
export const paymentSchema = z.object({
  id: uuidSchema,
  amount: z.number().int(),
  fee: z.number().int(),
  status: paymentStatusSchema,
  txHash: z.string().nullable(),
  chain: z.string(),
  token: z.string(),
  productId: uuidSchema,
  fromAddress: z.string().nullable(),
  toAddress: z.string().nullable(),
  refundedCents: z.number().int(),
  metadata: metadataSchema,
  livemode: z.boolean(),
  createdAt: dateSchema,
  customer: customerInfoSchema,
});

export const refundSchema = z.object({
  id: uuidSchema,
  paymentId: uuidSchema,
  amount: z.number().int(),
  reason: z.string().nullable(),
  txHash: z.string(),
  status: paymentStatusSchema,
  createdAt: dateSchema,
});

export const refundRequestSchema = z.object({
  id: uuidSchema,
  paymentId: uuidSchema,
  customerId: z.string(),
  amount: z.number().int(),
  reason: z.string().nullable(),
  status: refundRequestStatusSchema,
  merchantReason: z.string().nullable(),
  refundId: uuidSchema.nullable(),
  decidedAt: dateSchema.nullable(),
  createdAt: dateSchema,
});

export const invoiceSchema = z.object({
  id: uuidSchema,
  number: z.string(),
  totalCents: z.number().int(),
  currency: z.string(),
  issuedAt: dateSchema,
  emailStatus: z.enum(["pending", "sent", "failed", "skipped"]),
});

// A row of the list of all invoices.
export const invoiceSummarySchema = invoiceSchema.extend({
  paymentId: uuidSchema,
  customerId: z.string(),
  livemode: z.boolean(),
});
