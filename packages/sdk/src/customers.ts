import { buildQuery, request } from "./request";
import type {
  DeleteCustomerOptions,
  DeleteCustomerResult,
  ListCustomersResult,
  ListParams,
  PaylixConfig,
  CreateCustomerParams,
  UpdateCustomerParams,
  Customer,
  CustomerDetail,
  RequestConfig,
} from "./types";

export async function createCustomer(
  config: PaylixConfig,
  params: CreateCustomerParams,
  options?: RequestConfig,
): Promise<Customer> {
  const data = await request<{ customer: Customer }>(
    config,
    "POST",
    "/api/customers",
    { body: params, idempotencyKey: options?.idempotencyKey },
  );
  return data.customer;
}

export async function getCustomer(
  config: PaylixConfig,
  id: string,
): Promise<CustomerDetail> {
  return request<CustomerDetail>(
    config,
    "GET",
    `/api/customers/${encodeURIComponent(id)}`,
  );
}

export async function updateCustomer(
  config: PaylixConfig,
  id: string,
  params: UpdateCustomerParams,
): Promise<Customer> {
  const data = await request<{ customer: Customer }>(
    config,
    "PATCH",
    `/api/customers/${encodeURIComponent(id)}`,
    { body: params },
  );
  return data.customer;
}

export async function deleteCustomer(
  config: PaylixConfig,
  id: string,
  options?: DeleteCustomerOptions,
): Promise<DeleteCustomerResult> {
  return request<DeleteCustomerResult>(
    config,
    "POST",
    `/api/customers/${encodeURIComponent(id)}/delete`,
    {
      ...(options?.erase ? { body: { erase: true } } : {}),
      idempotencyKey: options?.idempotencyKey,
    },
  );
}

export async function listCustomers(
  config: PaylixConfig,
  params?: ListParams,
): Promise<ListCustomersResult> {
  return request<ListCustomersResult>(config, "GET", "/api/customers", {
    query: buildQuery(params),
  });
}
