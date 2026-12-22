import { WEBHOOK_EVENT_NAMES } from "@paylix/config/api-contract";
import { z } from "zod/v4";
import { dateSchema, uuidSchema } from "./shared";

const events = z.array(z.enum(WEBHOOK_EVENT_NAMES)).min(1).max(WEBHOOK_EVENT_NAMES.length);

export const createWebhookSchema = z.object({ url: z.string().url(), events });

export const updateWebhookSchema = z.object({
  url: z.string().url().optional(),
  events: events.optional(),
  isActive: z.boolean().optional(),
});

export const sendTestWebhookSchema = z.object({ event: z.enum(WEBHOOK_EVENT_NAMES) });

export const webhookSchema = z.object({
  id: uuidSchema,
  organizationId: z.string(),
  url: z.string(),
  events: z.array(z.string()),
  isActive: z.boolean(),
  livemode: z.boolean(),
  createdAt: dateSchema,
});

export const createdWebhookSchema = webhookSchema.extend({ secret: z.string() });

export const webhookDeliverySchema = z.object({
  id: uuidSchema,
  event: z.string(),
  status: z.enum(["pending", "delivered", "failed"]),
  httpStatus: z.number().int().nullable(),
  attempts: z.number().int(),
  createdAt: dateSchema,
});

export const replayResultSchema = z.object({
  deliveryId: uuidSchema,
  status: z.enum(["delivered", "failed"]),
  httpStatus: z.number().int().nullish(),
  error: z.string().optional(),
});

export const sendTestResultSchema = replayResultSchema.extend({ eventId: z.string() });
