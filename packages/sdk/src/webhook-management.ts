import { buildQuery, pathId, request } from "./request";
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
    `/api/webhooks/${pathId(id)}`,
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
    `/api/webhooks/${pathId(id)}`,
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
    `/api/webhooks/${pathId(id)}`,
  );
}

export interface ReplayWebhookDeliveryResult {
  deliveryId: string;
  /** `pending`: queued, but not sent within the time the server waits. */
  status: "delivered" | "failed" | "pending";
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
    `/api/webhooks/deliveries/${pathId(deliveryId)}/replay`,
    { idempotencyKey: options?.idempotencyKey },
  );
}

export interface SendTestWebhookResult {
  deliveryId: string;
  /**
   * Marks this test, `evt_test_…`. Not the `id` your endpoint receives; find
   * that with `deliveryId` in `listWebhookDeliveries`.
   */
  eventId: string;
  /** `pending`: queued, but not sent within the time the server waits. */
  status: "delivered" | "failed" | "pending";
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
    `/api/webhooks/${pathId(webhookId)}/send-test`,
    { body: { event }, idempotencyKey: options?.idempotencyKey },
  );
}

export interface WebhookDelivery {
  id: string;
  webhookId: string;
  /** The `id` inside the payload; the same on every retry and replay. */
  eventId: string;
  event: string;
  payload: Record<string, unknown>;
  status: "pending" | "delivered" | "failed";
  /** What your endpoint answered; `null` when it did not answer. */
  httpStatus: number | null;
  /** The start of what your endpoint answered. */
  responseBody: string | null;
  lastError: string | null;
  attempts: number;
  /** `null` when delivered or given up. */
  nextRetryAt: string | null;
  createdAt: string;
}

export interface ListWebhookDeliveriesParams extends ListParams {
  status?: WebhookDelivery["status"];
  event?: string;
}

export interface ListWebhookDeliveriesResult {
  deliveries: WebhookDelivery[];
  has_more: boolean;
}

export async function listWebhookDeliveries(
  config: PaylixConfig,
  webhookId: string,
  params?: ListWebhookDeliveriesParams,
): Promise<ListWebhookDeliveriesResult> {
  return request<ListWebhookDeliveriesResult>(
    config,
    "GET",
    `/api/webhooks/${pathId(webhookId)}/deliveries`,
    { query: buildQuery(params) },
  );
}

export interface RotateWebhookSecretResult {
  id: string;
  /** The new secret; not shown again. */
  secret: string;
  /** Until then events are signed with the old secret too. */
  previousSecretExpiresAt: string;
}

export async function rotateWebhookSecret(
  config: PaylixConfig,
  id: string,
  options?: RequestConfig,
): Promise<RotateWebhookSecretResult> {
  return request<RotateWebhookSecretResult>(
    config,
    "POST",
    `/api/webhooks/${pathId(id)}/rotate-secret`,
    { idempotencyKey: options?.idempotencyKey },
  );
}
