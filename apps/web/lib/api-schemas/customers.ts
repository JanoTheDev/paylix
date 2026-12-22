import { z } from "zod/v4";
import { invoiceSchema } from "./payments";
import { dateSchema, metadataSchema, uuidSchema } from "./shared";
import { subscriptionStatusSchema } from "./subscriptions";

const fields = {
  firstName: z.string().trim().max(100).nullish(),
  lastName: z.string().trim().max(100).nullish(),
  email: z.string().trim().email().nullish(),
  walletAddress: z.string().trim().max(100).nullish(),
  country: z.string().trim().length(2).nullish(),
  taxId: z.string().trim().max(100).nullish(),
};

// The route also asks for at least one of name, email and wallet.
export const createCustomerSchema = z.object({
  ...fields,
  metadata: metadataSchema.optional().default({}),
});

export const updateCustomerSchema = z.object({
  ...fields,
  phone: z.string().trim().max(50).nullish(),
  metadata: metadataSchema.optional(),
});

export const deleteCustomerSchema = z.object({
  /** Also remove the personal data, which cannot be undone. */
  erase: z.boolean().optional(),
});

export const deletedCustomerSchema = z.object({
  ok: z.literal(true),
  erased: z.boolean(),
  liveSubscriptions: z.array(uuidSchema),
});

export const customerSchema = z.object({
  id: uuidSchema,
  customerId: z.string(),
  organizationId: z.string(),
  email: z.string().nullable(),
  firstName: z.string().nullable(),
  lastName: z.string().nullable(),
  phone: z.string().nullable(),
  walletAddress: z.string().nullable(),
  country: z.string().nullable(),
  taxId: z.string().nullable(),
  source: z.string(),
  metadata: metadataSchema,
  deletedAt: dateSchema.nullable(),
  createdAt: dateSchema,
});

export const customerDetailSchema = z.object({
  customer: customerSchema,
  payments: z.array(
    z.object({
      id: uuidSchema,
      amount: z.number().int(),
      fee: z.number().int(),
      status: z.string(),
      txHash: z.string().nullable(),
      createdAt: dateSchema,
      productName: z.string().nullable(),
      productType: z.string().nullable(),
      metadata: metadataSchema,
    }),
  ),
  subscriptions: z.array(
    z.object({
      id: uuidSchema,
      status: subscriptionStatusSchema,
      createdAt: dateSchema,
      nextChargeDate: dateSchema.nullable(),
      trialEndsAt: dateSchema.nullable(),
      productName: z.string().nullable(),
      metadata: metadataSchema,
    }),
  ),
  invoices: z.array(invoiceSchema.extend({ hostedToken: z.string() })),
});

export const customerInvoiceSchema = invoiceSchema.extend({
  subtotalCents: z.number().int(),
  taxCents: z.number().int(),
  taxLabel: z.string().nullable(),
  hostedUrl: z.string(),
  invoicePdfUrl: z.string(),
  receiptPdfUrl: z.string(),
});

export const portalSessionSchema = z.object({ url: z.string() });
