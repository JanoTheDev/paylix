import { buildQuery, pathId, request } from "./request";
import type {
  PaylixConfig,
  PaymentSummary,
  ListPaymentsParams,
  VerifyPaymentResult,
} from "./types";

export async function listPayments(
  config: PaylixConfig,
  params?: ListPaymentsParams,
): Promise<PaymentSummary[]> {
  return request<PaymentSummary[]>(config, "GET", "/api/payments", {
    query: buildQuery(params),
  });
}

/**
 * Fetches one payment.
 *
 * The same as `verifyPayment`: both read `GET /api/payments/{id}`.
 */
export async function getPayment(
  config: PaylixConfig,
  id: string,
): Promise<VerifyPaymentResult> {
  return request<VerifyPaymentResult>(
    config,
    "GET",
    `/api/payments/${pathId(id)}`,
  );
}
