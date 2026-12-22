import { buildQuery, request } from "./request";
import type { ListParams, PaylixConfig, RequestConfig } from "./types";

export interface PaymentRequestLine {
  description: string;
  quantity: number;
  /** Price of one, in the token's smallest unit. */
  unitAmount: string;
}

export type PaymentRequestStatus = "open" | "paid" | "void";

export interface CreatePaymentRequestParams {
  /** Your own customer id. Required unless you give `recipientEmail`. */
  customerId?: string;
  recipientName?: string;
  recipientEmail?: string;
  lines: PaymentRequestLine[];
  networkKey: string;
  tokenSymbol: string;
  /** Added on top of the lines. `1900` is 19%. */
  taxRateBps?: number;
  taxLabel?: string;
  /** Shown to the customer. */
  note?: string;
  /** ISO-8601 timestamp. */
  dueAt?: string;
  remindersEnabled?: boolean;
  /** Also mail the link to `recipientEmail`. */
  sendEmail?: boolean;
}

export interface PaymentRequest {
  id: string;
  status: PaymentRequestStatus;
  /**
   * Link for the customer. Only in the answer to a create: Paylix does not
   * store it.
   */
  url?: string;
  customerId: string | null;
  recipientName: string | null;
  recipientEmail: string | null;
  lines: PaymentRequestLine[];
  /** Amounts are in the token's smallest unit. */
  subtotalAmount: string;
  taxAmount: string | null;
  taxRateBps: number | null;
  taxLabel: string | null;
  /** What the customer pays, tax included. */
  amount: string;
  networkKey: string;
  tokenSymbol: string;
  note: string | null;
  dueAt: string | null;
  remindersEnabled: boolean;
  paymentId: string | null;
  livemode: boolean;
  sentAt: string | null;
  paidAt: string | null;
  voidedAt: string | null;
  createdAt: string;
}

export interface ListPaymentRequestsParams extends ListParams {
  status?: PaymentRequestStatus;
}

export interface ListPaymentRequestsResult {
  paymentRequests: PaymentRequest[];
  has_more: boolean;
}

export async function createPaymentRequest(
  config: PaylixConfig,
  params: CreatePaymentRequestParams,
  options?: RequestConfig,
): Promise<PaymentRequest> {
  return request<PaymentRequest>(config, "POST", "/api/payment-requests", {
    body: params,
    idempotencyKey: options?.idempotencyKey,
  });
}

export async function getPaymentRequest(
  config: PaylixConfig,
  id: string,
): Promise<PaymentRequest> {
  return request<PaymentRequest>(
    config,
    "GET",
    `/api/payment-requests/${encodeURIComponent(id)}`,
  );
}

export async function listPaymentRequests(
  config: PaylixConfig,
  params?: ListPaymentRequestsParams,
): Promise<ListPaymentRequestsResult> {
  return request<ListPaymentRequestsResult>(
    config,
    "GET",
    "/api/payment-requests",
    { query: buildQuery(params) },
  );
}

export async function voidPaymentRequest(
  config: PaylixConfig,
  id: string,
  options?: RequestConfig,
): Promise<PaymentRequest> {
  return request<PaymentRequest>(
    config,
    "POST",
    `/api/payment-requests/${encodeURIComponent(id)}/void`,
    { idempotencyKey: options?.idempotencyKey },
  );
}
