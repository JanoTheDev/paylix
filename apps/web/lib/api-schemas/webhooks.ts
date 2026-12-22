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
  webhookId: uuidSchema,
  /** The `id` inside the payload; the same on every retry and replay. */
  eventId: uuidSchema,
  event: z.string(),
  payload: z.record(z.string(), z.unknown()),
  status: z.enum(["pending", "delivered", "failed"]),
  httpStatus: z.number().int().nullable(),
  /** The start of what the endpoint answered. */
  responseBody: z.string().nullable(),
  lastError: z.string().nullable(),
  attempts: z.number().int(),
  /** Null when delivered or given up. */
  nextRetryAt: dateSchema.nullable(),
  createdAt: dateSchema,
});

export const rotatedSecretSchema = z.object({
  id: uuidSchema,
  secret: z.string(),
  /** Until then events are signed with the old secret too. */
  previousSecretExpiresAt: dateSchema,
});

export const replayResultSchema = z.object({
  deliveryId: uuidSchema,
  /** `pending`: not sent yet, the sender did not answer in time. */
  status: z.enum(["delivered", "failed", "pending"]),
  httpStatus: z.number().int().nullish(),
  error: z.string().optional(),
});

export const sendTestResultSchema = replayResultSchema.extend({ eventId: z.string() });
