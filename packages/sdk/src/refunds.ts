import { buildQuery, request } from "./request";
import type { ListParams, PaylixConfig, PaymentStatus, RequestConfig } from "./types";

export interface RefundPaymentParams {
  paymentId: string;
  /** Integer cents. `1000` = $10.00. Must not exceed the unrefunded balance. */
  amount: number;
  /**
   * 0x-prefixed 32-byte hex of the merchant → buyer transfer you already
   * broadcast. Paylix is non-custodial: it records the refund, it does not
   * move funds. Send the tokens first, then call this.
   */
  txHash: string;
  /** Free-text note stored on the refund and included in the webhook. */
  reason?: string;
}

export interface Refund {
  id: string;
  paymentId: string;
  /** Integer cents. */
  amount: number;
  reason: string | null;
  txHash: string;
  status: PaymentStatus;
  createdAt: string;
}

/**
 * Records a refund against a payment.
 *
 * This does **not** transfer tokens — broadcast the merchant → buyer
 * transfer yourself and pass its `txHash`. The indexer confirms the hash
 * on-chain and flips the refund to `confirmed`.
 */
export async function refundPayment(
  config: PaylixConfig,
  params: RefundPaymentParams,
  options?: RequestConfig,
): Promise<Refund> {
  const { paymentId, ...body } = params;
  return request<Refund>(
    config,
    "POST",
    `/api/payments/${encodeURIComponent(paymentId)}/refund`,
    { body, idempotencyKey: options?.idempotencyKey },
  );
}

export interface ListRefundsResult {
  refunds: Refund[];
  has_more: boolean;
}

export async function listRefunds(
  config: PaylixConfig,
  params?: ListParams,
): Promise<ListRefundsResult> {
  return request<ListRefundsResult>(config, "GET", "/api/refunds", {
    query: buildQuery(params),
  });
}

export type RefundRequestStatus =
  | "pending"
  | "approved"
  | "declined"
  | "expired";

/** A customer asking for a refund in the portal. You decide in the dashboard. */
export interface RefundRequest {
  id: string;
  paymentId: string;
  customerId: string;
  /** Integer cents. */
  amount: number;
  reason: string | null;
  status: RefundRequestStatus;
  merchantReason: string | null;
  /** Set once approved. */
  refundId: string | null;
  decidedAt: string | null;
  createdAt: string;
}

export interface ListRefundRequestsParams extends ListParams {
  status?: RefundRequestStatus;
}

export async function listRefundRequests(
  config: PaylixConfig,
  params?: ListRefundRequestsParams,
): Promise<RefundRequest[]> {
  return request<RefundRequest[]>(config, "GET", "/api/refund-requests", {
    query: buildQuery(params),
  });
}
