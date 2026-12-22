import { db } from "./db";
import { apiKeys } from "@paylix/db/schema";
import { eq, and, or } from "drizzle-orm";
import { hashApiKey, verifyApiKeyHash } from "./api-key-utils";
import { checkRateLimitAsync } from "./rate-limit";
import { NextResponse } from "next/server";

export type ApiKeyAuth = {
  organizationId: string;
  keyId: string;
  keyType: "publishable" | "secret";
  livemode: boolean;
  /** For the answer, so a client can slow down before it is refused. */
  rateLimitHeaders: Record<string, string>;
  rateLimitResponse?: undefined;
};

export type ApiKeyRateLimited = {
  rateLimitResponse: NextResponse;
};

export type ApiKeyResult = ApiKeyAuth | ApiKeyRateLimited | null;

/**
 * Derive the key's capabilities from its prefix.
 *
 *   pk_live_ / pk_test_ — publishable, safe to embed in client code
 *   sk_live_ / sk_test_ — secret, server-only, full access
 *
 * Anything else is unrecognised and must be rejected. The prefix — not the
 * DB row alone — is the contract the middleware advertises, so the two have
 * to agree before the key is honoured.
 */
export function parseApiKeyPrefix(
  key: string,
): { keyType: "publishable" | "secret"; livemode: boolean } | null {
  const m = /^(pk|sk)_(live|test)_[A-Za-z0-9_-]{16,}$/.exec(key);
  if (!m) return null;
  return {
    keyType: m[1] === "pk" ? "publishable" : "secret",
    livemode: m[2] === "live",
  };
}

const LIMIT_WINDOW_MS = 60_000;

async function limitKey(
  bucket: string,
  perMinute: number,
  what: string,
): Promise<{ headers: Record<string, string>; response?: NextResponse }> {
  const rl = await checkRateLimitAsync(bucket, perMinute, LIMIT_WINDOW_MS);
  // The limiter only knows the time left once it refuses; until then the full
  // window is the safe answer.
  const reset = String(Math.max(1, Math.ceil((rl.retryAfterMs ?? LIMIT_WINDOW_MS) / 1000)));
  const headers = {
    "RateLimit-Limit": String(perMinute),
    "RateLimit-Remaining": String(rl.remaining),
    "RateLimit-Reset": reset,
  };
  if (rl.ok) return { headers };
  return {
    headers,
    response: NextResponse.json(
      { error: { code: "rate_limited", message: `Rate limit exceeded${what}. Retry in ${reset}s` } },
      { status: 429, headers: { ...headers, "Retry-After": reset } },
    ),
  };
}

/** True when the request presents an API key, valid or not. */
export function hasBearer(headers: Headers): boolean {
  return /^bearer\b/i.test(headers.get("authorization")?.trim() ?? "");
}

export async function authenticateApiKey(
  request: { headers: Headers },
  // Fail closed: callers that genuinely want to accept a client-embeddable
  // publishable key must say so explicitly.
  requiredType: "publishable" | "secret" = "secret",
  routeLimit?: { key: string; perMinute: number },
): Promise<ApiKeyResult> {
  if (!hasBearer(request.headers)) return null;

  const key = request.headers.get("authorization")!.trim().slice(6).trim();
  const claimed = parseApiKeyPrefix(key);
  if (!claimed) return null; // unrecognised prefix → deny
  if (claimed.keyType !== requiredType) return null;

  const hash = hashApiKey(key);

  // Rotation support: accept either the current key_hash OR a previous
  // key_hash whose grace period hasn't elapsed. verifyApiKeyHash below
  // enforces the expires_at window even if both columns collide.
  const [found] = await db
    .select()
    .from(apiKeys)
    .where(
      and(
        or(eq(apiKeys.keyHash, hash), eq(apiKeys.previousKeyHash, hash)),
        eq(apiKeys.isActive, true),
      ),
    );

  if (!found) return null;

  const match = verifyApiKeyHash(
    { keyHash: found.keyHash, previousKeyHash: found.previousKeyHash, expiresAt: found.expiresAt },
    hash,
    new Date(),
  );
  if (!match) return null;

  // The stored row and the presented prefix must agree on both capability and
  // mode. A mismatch means the row was tampered with or minted incorrectly —
  // either way, deny rather than pick a winner.
  if (found.type !== requiredType) return null;
  if (found.type !== claimed.keyType) return null;
  if (found.livemode !== claimed.livemode) return null;

  const livemode = found.livemode;
  const baseLimit = found.type === "publishable" ? 200 : 100;
  const maxPerMinute = livemode ? baseLimit : Math.floor(baseLimit * 2.5);
  const overall = await limitKey(`api:${found.id}`, maxPerMinute, "");
  if (overall.response) return { rateLimitResponse: overall.response };

  let rateLimitHeaders = overall.headers;
  if (routeLimit) {
    const route = await limitKey(
      `${routeLimit.key}:${found.id}`,
      routeLimit.perMinute,
      ` for ${routeLimit.key}`,
    );
    if (route.response) return { rateLimitResponse: route.response };
    rateLimitHeaders = route.headers;
  }

  // Fire-and-forget lastUsedAt update; don't block the request on it.
  void db
    .update(apiKeys)
    .set({ lastUsedAt: new Date() })
    .where(eq(apiKeys.id, found.id))
    .catch(() => {});

  return {
    organizationId: found.organizationId,
    keyId: found.id,
    keyType: found.type,
    livemode,
    rateLimitHeaders,
  };
}
