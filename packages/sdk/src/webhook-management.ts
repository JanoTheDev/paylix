import { buildQuery, request } from "./request";
import type {
  ListParams,
  PaylixConfig,
  Webhook,
  CreateWebhookParams,
  UpdateWebhookParams,
  RequestConfig,
} from "./types";

export async function listWebhooks(
  config: PaylixConfig,
  params?: ListParams,
): Promise<Webhook[]> {
  return request<Webhook[]>(config, "GET", "/api/webhooks", {
    query: buildQuery(params),
  });
}

export async function createWebhook(
  config: PaylixConfig,
  params: CreateWebhookParams,
  options?: RequestConfig,
): Promise<Webhook> {
  return request<Webhook>(config, "POST", "/api/webhooks", { body: params, idempotencyKey: options?.idempotencyKey });
}

export async function getWebhook(
  config: PaylixConfig,
  id: string,
): Promise<Webhook> {
  return request<Webhook>(
    config,
    "GET",
    `/api/webhooks/${encodeURIComponent(id)}`,
  );
}

export async function updateWebhook(
  config: PaylixConfig,
  id: string,
  params: UpdateWebhookParams,
): Promise<Webhook> {
  return request<Webhook>(
    config,
    "PATCH",
    `/api/webhooks/${encodeURIComponent(id)}`,
    { body: params },
  );
}

export async function deleteWebhook(
  config: PaylixConfig,
  id: string,
): Promise<{ success: true }> {
  return request<{ success: true }>(
    config,
    "DELETE",
    `/api/webhooks/${encodeURIComponent(id)}`,
  );
}

export interface ReplayWebhookDeliveryResult {
  deliveryId: string;
  status: "delivered" | "failed";
  httpStatus?: number | null;
  error?: string;
}

export async function replayWebhookDelivery(
  config: PaylixConfig,
  deliveryId: string,
  options?: RequestConfig,
): Promise<ReplayWebhookDeliveryResult> {
  return request<ReplayWebhookDeliveryResult>(
    config,
    "POST",
    `/api/webhooks/deliveries/${encodeURIComponent(deliveryId)}/replay`,
    { idempotencyKey: options?.idempotencyKey },
  );
}

export interface SendTestWebhookResult {
  deliveryId: string;
  eventId: string;
  status: "delivered" | "failed";
  httpStatus?: number | null;
  error?: string;
}

export async function sendTestWebhook(
  config: PaylixConfig,
  webhookId: string,
  event: string,
  options?: RequestConfig,
): Promise<SendTestWebhookResult> {
  return request<SendTestWebhookResult>(
    config,
    "POST",
    `/api/webhooks/${encodeURIComponent(webhookId)}/send-test`,
    { body: { event }, idempotencyKey: options?.idempotencyKey },
  );
}

export interface WebhookDelivery {
  id: string;
  event: string;
  status: "pending" | "delivered" | "failed";
  /** What your endpoint answered; `null` when it did not answer. */
  httpStatus: number | null;
  attempts: number;
  createdAt: string;
}

export interface ListWebhookDeliveriesResult {
  deliveries: WebhookDelivery[];
  has_more: boolean;
}

export async function listWebhookDeliveries(
  config: PaylixConfig,
  webhookId: string,
  params?: ListParams,
): Promise<ListWebhookDeliveriesResult> {
  return request<ListWebhookDeliveriesResult>(
    config,
    "GET",
    `/api/webhooks/${encodeURIComponent(webhookId)}/deliveries`,
    { query: buildQuery(params) },
  );
}
