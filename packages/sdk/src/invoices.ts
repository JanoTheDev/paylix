import { buildQuery, request } from "./request";
import type {
  ListInvoicesResult,
  ListParams,
  PaylixConfig,
  CreatePortalSessionParams,
  CreatePortalSessionResult,
  ListCustomerInvoicesParams,
  ListCustomerInvoicesResult,
} from "./types";

export async function createPortalSession(
  config: PaylixConfig,
  params: CreatePortalSessionParams,
): Promise<CreatePortalSessionResult> {
  return request<CreatePortalSessionResult>(
    config,
    "GET",
    `/api/customers/${encodeURIComponent(params.customerId)}/portal-url`,
  );
}

export async function listCustomerInvoices(
  config: PaylixConfig,
  params: ListCustomerInvoicesParams,
): Promise<ListCustomerInvoicesResult> {
  const { customerId, ...paging } = params;
  return request<ListCustomerInvoicesResult>(
    config,
    "GET",
    `/api/customers/${encodeURIComponent(customerId)}/invoices`,
    { query: buildQuery(paging) },
  );
}

export async function listInvoices(
  config: PaylixConfig,
  params?: ListParams,
): Promise<ListInvoicesResult> {
  return request<ListInvoicesResult>(config, "GET", "/api/invoices", {
    query: buildQuery(params),
  });
}
