import { buildCheckoutBody } from "./checkout";
import { request } from "./request";
import type {
  ChangeSubscriptionPlanParams,
  CreateCheckoutResult,
  PaylixConfig,
  CreateSubscriptionParams,
  CreateSubscriptionResult,
  CancelSubscriptionParams,
  UpdateSubscriptionWalletParams,
  RequestConfig,
} from "./types";

export async function createSubscription(
  config: PaylixConfig,
  params: CreateSubscriptionParams,
  options?: RequestConfig,
): Promise<CreateSubscriptionResult> {
  const data = await request<{
    checkoutUrl: string;
    checkoutId: string;
    trialEndsAt?: string;
  }>(config, "POST", "/api/checkout", {
    body: buildCheckoutBody(params, "subscription"),
    idempotencyKey: options?.idempotencyKey,
  });

  return {
    checkoutUrl: data.checkoutUrl,
    checkoutId: data.checkoutId,
    trialEndsAt: typeof data.trialEndsAt === "string" ? data.trialEndsAt : null,
  };
}

export async function cancelSubscription(
  config: PaylixConfig,
  params: CancelSubscriptionParams,
  options?: RequestConfig,
): Promise<void> {
  await request<void>(
    config,
    "POST",
    `/api/subscriptions/${encodeURIComponent(params.subscriptionId)}/cancel-gasless`,
    { idempotencyKey: options?.idempotencyKey },
  );
}

export async function updateSubscriptionWallet(
  config: PaylixConfig,
  params: UpdateSubscriptionWalletParams,
  options?: RequestConfig,
): Promise<CreateCheckoutResult> {
  const { subscriptionId, ...body } = params;
  return request<CreateCheckoutResult>(
    config,
    "POST",
    `/api/subscriptions/${encodeURIComponent(subscriptionId)}/update-wallet`,
    { body, idempotencyKey: options?.idempotencyKey },
  );
}

export async function changeSubscriptionPlan(
  config: PaylixConfig,
  params: ChangeSubscriptionPlanParams,
  options?: RequestConfig,
): Promise<CreateCheckoutResult> {
  const { subscriptionId, ...body } = params;
  return request<CreateCheckoutResult>(
    config,
    "POST",
    `/api/subscriptions/${encodeURIComponent(subscriptionId)}/change-plan`,
    { body, idempotencyKey: options?.idempotencyKey },
  );
}
