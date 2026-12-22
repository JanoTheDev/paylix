import { pathId, request } from "./request";
import type { Checkout, PaylixConfig, CreateCheckoutParams, CreateCheckoutResult, RequestConfig } from "./types";

/**
 * Builds the `POST /api/checkout` body shared by one-time checkouts and
 * subscriptions. Only defined keys are sent so the server's defaults apply.
 */
export function buildCheckoutBody(
  params: CreateCheckoutParams,
  type?: "subscription",
): Record<string, unknown> {
  // Dropping it would open a checkout that is not locked as the caller meant.
  for (const name of ["networkKey", "tokenSymbol"] as const) {
    if (params[name] === "") throw new Error(`Paylix: ${name} must not be empty`);
  }
  const body: Record<string, unknown> = { productId: params.productId };
  if (type) body.type = type;
  if (params.customerId) body.customerId = params.customerId;
  if (params.successUrl) body.successUrl = params.successUrl;
  if (params.cancelUrl) body.cancelUrl = params.cancelUrl;
  if (params.metadata) body.metadata = params.metadata;
  if (params.networkKey) body.networkKey = params.networkKey;
  if (params.tokenSymbol) body.tokenSymbol = params.tokenSymbol;
  if (params.quantity !== undefined) body.quantity = params.quantity;
  return body;
}

export async function createCheckout(
  config: PaylixConfig,
  params: CreateCheckoutParams,
  options?: RequestConfig,
): Promise<CreateCheckoutResult> {
  return request<CreateCheckoutResult>(config, "POST", "/api/checkout", {
    body: buildCheckoutBody(params),
    idempotencyKey: options?.idempotencyKey,
  });
}

/** Reads one checkout. */
export async function getCheckout(
  config: PaylixConfig,
  id: string,
): Promise<Checkout> {
  return request<Checkout>(
    config,
    "GET",
    `/api/checkout/${pathId(id)}`,
  );
}
