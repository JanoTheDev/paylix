import { buildQuery, request } from "./request";
import type {
  ListParams,
  PaylixConfig,
  CreateProductParams,
  UpdateProductParams,
  Product,
  RequestConfig,
} from "./types";

export async function createProduct(
  config: PaylixConfig,
  params: CreateProductParams,
  options?: RequestConfig,
): Promise<Product> {
  return request<Product>(config, "POST", "/api/products", { body: params, idempotencyKey: options?.idempotencyKey });
}

export async function updateProduct(
  config: PaylixConfig,
  id: string,
  params: UpdateProductParams,
): Promise<Product> {
  return request<Product>(
    config,
    "PATCH",
    `/api/products/${encodeURIComponent(id)}`,
    { body: params },
  );
}

export async function listProducts(
  config: PaylixConfig,
  params?: ListParams,
): Promise<Product[]> {
  return request<Product[]>(config, "GET", "/api/products", {
    query: buildQuery(params),
  });
}

export async function getProduct(
  config: PaylixConfig,
  id: string,
): Promise<Product> {
  return request<Product>(
    config,
    "GET",
    `/api/products/${encodeURIComponent(id)}`,
  );
}
