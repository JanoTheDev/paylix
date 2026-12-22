import { request } from "./request";
import type { PaylixConfig, RequestConfig } from "./types";

/**
 * Pushes a trial's end date further out. Only valid while the
 * subscription is `trialing`; the trial converter picks up the new date on
 * its next tick.
 *
 * @param days Whole days to add to the current `trialEndsAt`.
 */
export async function extendTrial(
  config: PaylixConfig,
  subscriptionId: string,
  days: number,
  options?: RequestConfig,
): Promise<{ success: true; trialEndsAt: string }> {
  return request<{ success: true; trialEndsAt: string }>(
    config,
    "POST",
    `/api/subscriptions/${encodeURIComponent(subscriptionId)}/extend-trial`,
    { body: { days }, idempotencyKey: options?.idempotencyKey },
  );
}

/**
 * Records a zero-amount ("complimentary") charge for the current billing
 * period and advances `nextChargeDate` by one interval. Nothing moves
 * on-chain — use this to comp a customer without cancelling their
 * subscription.
 */
export async function compCharge(
  config: PaylixConfig,
  subscriptionId: string,
  options?: RequestConfig,
): Promise<{ success: true; paymentId: string; nextChargeDate: string }> {
  return request<{ success: true; paymentId: string; nextChargeDate: string }>(
    config,
    "POST",
    `/api/subscriptions/${encodeURIComponent(subscriptionId)}/comp-charge`,
    { idempotencyKey: options?.idempotencyKey },
  );
}

/**
 * Moves the next charge to a specific instant, shifting the whole billing
 * anchor. Useful for aligning a customer to a calendar boundary.
 *
 * @param nextChargeDate ISO-8601 timestamp. Must be in the future.
 */
export async function rescheduleSubscription(
  config: PaylixConfig,
  subscriptionId: string,
  nextChargeDate: string,
  options?: RequestConfig,
): Promise<{ success: true; nextChargeDate: string }> {
  return request<{ success: true; nextChargeDate: string }>(
    config,
    "POST",
    `/api/subscriptions/${encodeURIComponent(subscriptionId)}/reschedule`,
    { body: { nextChargeDate }, idempotencyKey: options?.idempotencyKey },
  );
}

/** Stops charging until {@link resumeSubscription}. */
export async function pauseSubscription(
  config: PaylixConfig,
  subscriptionId: string,
  options?: RequestConfig,
): Promise<void> {
  await request<unknown>(
    config,
    "POST",
    `/api/subscriptions/${encodeURIComponent(subscriptionId)}/pause`,
    { idempotencyKey: options?.idempotencyKey },
  );
}

/**
 * Continues charging after a pause. Only the side that paused can resume:
 * a pause by the customer is theirs to end.
 */
export async function resumeSubscription(
  config: PaylixConfig,
  subscriptionId: string,
  options?: RequestConfig,
): Promise<void> {
  await request<unknown>(
    config,
    "POST",
    `/api/subscriptions/${encodeURIComponent(subscriptionId)}/resume`,
    { idempotencyKey: options?.idempotencyKey },
  );
}

/** Ends a trial at once; nothing is ever charged. */
export async function cancelTrial(
  config: PaylixConfig,
  subscriptionId: string,
  options?: RequestConfig,
): Promise<void> {
  await request<unknown>(
    config,
    "POST",
    `/api/subscriptions/${encodeURIComponent(subscriptionId)}/cancel-trial`,
    { idempotencyKey: options?.idempotencyKey },
  );
}

/** Tries the first charge of a trial in `trial_conversion_failed` again. */
export async function retryTrial(
  config: PaylixConfig,
  subscriptionId: string,
  options?: RequestConfig,
): Promise<void> {
  await request<unknown>(
    config,
    "POST",
    `/api/subscriptions/${encodeURIComponent(subscriptionId)}/retry-trial`,
    { idempotencyKey: options?.idempotencyKey },
  );
}
