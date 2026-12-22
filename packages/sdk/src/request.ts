import type { ListParams, PaylixConfig } from "./types";
import {
  PaylixError,
  defaultCodeForStatus,
  errorTypeForStatus,
} from "./errors";

export type HttpMethod = "GET" | "POST" | "PATCH" | "PUT" | "DELETE";

/** Default per-request timeout. Node's `fetch` has none of its own. */
export const DEFAULT_TIMEOUT_MS = 30_000;
/** Default number of *extra* attempts after the first one fails. */
export const DEFAULT_MAX_RETRIES = 2;
/** Base of the exponential backoff, in ms. */
const RETRY_BASE_DELAY_MS = 250;
/** Never wait longer than this between attempts. */
const RETRY_MAX_DELAY_MS = 8_000;

export interface RequestOptions {
  /** JSON request body. Omit for bodyless requests. */
  body?: unknown;
  /** Query string including the leading `?`, or `""`. */
  query?: string;
  /**
   * Idempotency key. Auto-generated for `POST` when omitted, so that a
   * replayed create is collapsed by the server.
   */
  idempotencyKey?: string;
}

interface NormalizedError {
  message: string;
  code?: string;
}

function trimTrailingSlash(url: string): string {
  return url.endsWith("/") ? url.replace(/\/+$/, "") : url;
}

/**
 * The API has emitted four different error envelopes over its lifetime.
 * Accept all of them rather than letting a precise validation message get
 * flattened into `"Bad Request"`.
 */
function normalizeErrorBody(body: unknown): NormalizedError | null {
  if (typeof body === "string" && body.trim()) return { message: body };
  if (typeof body !== "object" || body === null) return null;

  const record = body as Record<string, unknown>;
  const err = record.error;

  // { error: "Product not found" }
  if (typeof err === "string" && err.trim()) return { message: err };

  // { error: { code, message } }
  if (typeof err === "object" && err !== null) {
    const inner = err as Record<string, unknown>;
    const message =
      typeof inner.message === "string" ? inner.message : undefined;
    const code = typeof inner.code === "string" ? inner.code : undefined;
    if (message || code) return { message: message ?? code!, code };
  }

  // { message: "..." } / { detail: "..." }
  for (const key of ["message", "detail"] as const) {
    const value = record[key];
    if (typeof value === "string" && value.trim()) return { message: value };
  }

  return null;
}

function parseRetryAfter(header: string | null | undefined): number | undefined {
  if (!header) return undefined;
  const seconds = Number(header);
  if (Number.isFinite(seconds) && seconds >= 0) return seconds;
  const date = Date.parse(header);
  if (Number.isFinite(date)) {
    return Math.max(0, Math.round((date - Date.now()) / 1000));
  }
  return undefined;
}

function readHeader(res: Response, name: string): string | undefined {
  // Test doubles and some fetch polyfills omit `headers` entirely.
  const headers = (res as { headers?: { get?(k: string): string | null } })
    .headers;
  if (!headers || typeof headers.get !== "function") return undefined;
  return headers.get(name) ?? undefined;
}

/** The raw body. Some test doubles only have `json()`. */
async function readText(res: Response): Promise<string> {
  if (typeof res.text === "function") return res.text();
  if (typeof res.json !== "function") return "";
  return res.json().then(
    (body: unknown) => JSON.stringify(body) ?? "",
    () => "",
  );
}

function parseJson(text: string): { ok: true; body: unknown } | { ok: false } {
  try {
    return { ok: true, body: JSON.parse(text) };
  } catch {
    return { ok: false };
  }
}

function randomId(): string {
  const cryptoRef = (globalThis as { crypto?: Crypto }).crypto;
  if (cryptoRef && typeof cryptoRef.randomUUID === "function") {
    return cryptoRef.randomUUID();
  }
  // Non-cryptographic fallback for runtimes without WebCrypto. Uniqueness,
  // not unpredictability, is what an idempotency key needs.
  return `${Date.now().toString(36)}-${Math.random()
    .toString(36)
    .slice(2, 12)}-${Math.random().toString(36).slice(2, 12)}`;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * How long to wait before the next attempt, or `null` when the server wants a
 * longer wait than this SDK sleeps: trying earlier is certain to fail.
 */
function backoffDelay(attempt: number, retryAfterSeconds = 0): number | null {
  if (retryAfterSeconds * 1000 > RETRY_MAX_DELAY_MS) return null;
  const exponential = Math.min(
    RETRY_BASE_DELAY_MS * 2 ** attempt,
    RETRY_MAX_DELAY_MS,
  );
  const jitter = Math.random() * RETRY_BASE_DELAY_MS;
  return Math.max(exponential + jitter, retryAfterSeconds * 1000);
}

/**
 * Single HTTP entry point for every SDK module.
 *
 * Responsibilities, in order: build the URL and headers once, apply a
 * timeout, retry safe failures with jittered exponential backoff, normalize
 * whichever error envelope the server used, and throw a `PaylixError` that
 * carries the status, code, and body instead of a formatted string.
 */
export async function request<T>(
  config: PaylixConfig,
  method: HttpMethod,
  path: string,
  options: RequestOptions = {},
): Promise<T> {
  const url = `${trimTrailingSlash(config.backendUrl)}${path}${options.query ?? ""}`;
  const doFetch = config.fetch ?? globalThis.fetch;
  if (typeof doFetch !== "function") {
    throw new PaylixError(
      "Paylix: global fetch is unavailable. Use Node 20+ or pass a `fetch` implementation in PaylixConfig.",
      { type: "connection", status: 0, code: "no_fetch", method, path },
    );
  }

  const hasBody = options.body !== undefined;
  // A blank key is dropped on the way, and with it the protection the caller
  // asked for. Other characters cannot be sent in a header.
  if (
    options.idempotencyKey !== undefined &&
    !/^(?=.*\S)[\x20-\x7e]{1,255}$/.test(options.idempotencyKey)
  ) {
    throw new Error(
      "Paylix: idempotencyKey must be 1 to 255 plain letters, digits or signs (ASCII), and not blank",
    );
  }
  const idempotencyKey =
    options.idempotencyKey ?? (method === "POST" ? randomId() : undefined);

  const headers: Record<string, string> = {
    Authorization: `Bearer ${config.apiKey}`,
  };
  if (hasBody) headers["Content-Type"] = "application/json";
  if (idempotencyKey) headers["Idempotency-Key"] = idempotencyKey;

  const timeoutMs = config.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const maxRetries = Math.max(0, config.maxRetries ?? DEFAULT_MAX_RETRIES);
  // A 429 is rejected by the rate limiter before the handler mutates
  // anything, so replaying it is safe. A 5xx or a dropped socket may
  // already have been applied server-side, so only replay those when the
  // verb is idempotent or the request carries a key the server dedupes on.
  const replaySafe =
    method === "GET" ||
    method === "PUT" ||
    method === "DELETE" ||
    idempotencyKey !== undefined;

  for (let attempt = 0; ; attempt++) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    let res: Response;
    let text: string;

    try {
      res = await doFetch(url, {
        method,
        headers,
        signal: controller.signal,
        ...(hasBody ? { body: JSON.stringify(options.body) } : {}),
      });
      // Inside the try, before the timer is cleared: a body can stall or
      // break off just like the request itself.
      text = await readText(res);
    } catch (cause) {
      const aborted = controller.signal.aborted;
      if (replaySafe && attempt < maxRetries) {
        await sleep(backoffDelay(attempt) ?? 0);
        continue;
      }
      throw new PaylixError(
        aborted
          ? `Paylix request timed out after ${timeoutMs}ms (${method} ${path})`
          : `Paylix could not reach ${url}: ${
              cause instanceof Error ? cause.message : String(cause)
            }`,
        {
          type: aborted ? "timeout" : "connection",
          status: 0,
          code: aborted ? "timeout" : "connection_error",
          method,
          path,
          cause,
        },
      );
    } finally {
      clearTimeout(timer);
    }

    const status = typeof res.status === "number" ? res.status : 0;
    const parsed = parseJson(text);

    if (res.ok) {
      if (parsed.ok) return parsed.body as T;
      if (status === 204) return undefined as T;
      // Every route answers in JSON, so this did not come from Paylix.
      throw new PaylixError(
        `Paylix: the answer is not JSON. Does backendUrl point at your Paylix server? (${status} ${method} ${path})`,
        { type: "api", status, code: "invalid_response", method, path, body: text },
      );
    }

    const body = parsed.ok ? parsed.body : undefined;
    const retryAfterSeconds = parseRetryAfter(readHeader(res, "retry-after"));

    const retryable =
      status === 429 || (replaySafe && status >= 500 && status <= 599);
    const delay = backoffDelay(attempt, retryAfterSeconds);
    if (retryable && attempt < maxRetries && delay !== null) {
      await sleep(delay);
      continue;
    }

    const normalized = normalizeErrorBody(body);
    const statusText =
      typeof res.statusText === "string" && res.statusText ? res.statusText : "";
    const detail =
      normalized?.message ?? (statusText || `HTTP ${status || "error"}`);
    const suffix = status ? `${status} ${method} ${path}` : `${method} ${path}`;

    throw new PaylixError(`${detail} (${suffix})`, {
      type: errorTypeForStatus(status),
      status,
      code: normalized?.code ?? defaultCodeForStatus(status),
      method,
      path,
      body,
      requestId: readHeader(res, "x-request-id"),
      retryAfterSeconds,
    });
  }
}

/**
 * An id as part of a path. An empty one, "." or ".." would silently become
 * another route: a list of everything instead of one row.
 */
export function pathId(id: string): string {
  if (typeof id !== "string" || /^\s*$|^\.{1,2}$/.test(id)) {
    throw new Error(`Paylix: ${JSON.stringify(id)} is not an id`);
  }
  return encodeURIComponent(id);
}

/** Serializes the filters and paging of the list methods. */
export function buildQuery(
  params: (ListParams & {
    customerId?: string;
    status?: string;
    event?: string;
    metadata?: Record<string, string>;
  }) = {},
): string {
  // Dropping it would list everybody's rows.
  if (params.customerId !== undefined && !params.customerId) {
    throw new Error("Paylix: customerId must not be empty; leave it out to list every customer");
  }
  const qs = new URLSearchParams();
  const set = (name: string, value: string | number | undefined) => {
    if (value !== undefined && value !== "") qs.set(name, String(value));
  };
  set("customerId", params.customerId);
  set("status", params.status);
  set("event", params.event);
  set("limit", params.limit);
  set("starting_after", params.startingAfter);
  set("created_after", params.createdAfter);
  set("created_before", params.createdBefore);
  for (const [k, v] of Object.entries(params.metadata ?? {})) {
    qs.set(`metadata[${k}]`, v);
  }
  const str = qs.toString();
  return str ? `?${str}` : "";
}
