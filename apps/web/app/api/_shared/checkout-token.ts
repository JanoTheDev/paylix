/**
 * Who may change a checkout session.
 *
 * The session id is not a secret: it is in webhooks, logs and the merchant's
 * database. The link the buyer gets carries the session's own key as well
 * (`/checkout/<id>?key=...`). The page sends that key as a header, and the
 * answer sets a cookie for the calls that cannot carry a header, such as the
 * beacon sent when the tab closes. Without either, a session can be read and
 * paid, but not changed.
 *
 *  - `Path` is the session's own URL, so one cookie opens one session.
 *  - `httpOnly` keeps it away from scripts, `SameSite=Strict` from other sites,
 *    which matters because `middleware.ts` skips its Origin check here.
 */

import { createHash, createHmac, timingSafeEqual } from "node:crypto";
import type { NextResponse } from "next/server";

const COOKIE_NAME = "paylix_checkout";
const KEY_HEADER = "x-checkout-key";

/** Renewed by every call that carries the key. */
const TOKEN_TTL_MS = 60 * 60 * 1000;

function getSecret(): string {
  const secret =
    process.env.CHECKOUT_TOKEN_SECRET ?? process.env.BETTER_AUTH_SECRET;
  if (!secret || secret.length < 32) {
    throw new Error(
      "CHECKOUT_TOKEN_SECRET or BETTER_AUTH_SECRET (>=32 chars) is required to issue checkout session tokens",
    );
  }
  return secret;
}

function digest(sessionId: string, issuedAtMs: number): string {
  return createHmac("sha256", getSecret())
    .update(`${sessionId}.${issuedAtMs}`)
    .digest("hex");
}

/** `<issuedAtMs>.<hmac>`. Throws when the signing secret is unusable. */
export function signCheckoutToken(
  sessionId: string,
  now: Date = new Date(),
): string {
  const issuedAt = now.getTime();
  return `${issuedAt}.${digest(sessionId, issuedAt)}`;
}

function hexEquals(a: string, b: string): boolean {
  if (a.length !== b.length || a.length === 0) return false;
  if (!/^[0-9a-f]+$/i.test(b)) return false;
  try {
    return timingSafeEqual(Buffer.from(a, "hex"), Buffer.from(b, "hex"));
  } catch {
    return false;
  }
}

export function verifyCheckoutToken(
  token: string | null | undefined,
  sessionId: string,
  now: Date = new Date(),
): boolean {
  if (!token) return false;
  const parts = token.split(".");
  if (parts.length !== 2) return false;
  const [issuedAtRaw, provided] = parts;
  const issuedAt = Number.parseInt(issuedAtRaw, 10);
  if (!Number.isFinite(issuedAt)) return false;

  const age = now.getTime() - issuedAt;
  // Reject expired tokens and ones stamped in the future (clock tampering).
  if (age < -60_000 || age > TOKEN_TTL_MS) return false;

  try {
    return hexEquals(digest(sessionId, issuedAt), provided);
  } catch {
    // Missing/short secret — fail closed rather than accepting anything.
    return false;
  }
}

/** Minimal Cookie-header parser; route handlers get a plain `Request`. */
export function readCheckoutToken(request: Request): string | null {
  const header = request.headers.get("cookie");
  if (!header) return null;
  for (const part of header.split(";")) {
    const idx = part.indexOf("=");
    if (idx === -1) continue;
    if (part.slice(0, idx).trim() !== COOKIE_NAME) continue;
    try {
      return decodeURIComponent(part.slice(idx + 1).trim());
    } catch {
      return null;
    }
  }
  return null;
}

export type CheckoutProof = "key" | "cookie" | null;

/** How this request proves that it comes from the holder of the buyer's link. */
export function checkoutProof(
  request: Request,
  session: { id: string; clientSecret: string },
): CheckoutProof {
  const key = request.headers.get(KEY_HEADER);
  if (key) {
    const sha = (value: string) => createHash("sha256").update(value).digest();
    if (timingSafeEqual(sha(key), sha(session.clientSecret))) return "key";
  }
  return verifyCheckoutToken(readCheckoutToken(request), session.id) ? "cookie" : null;
}

/** Gives a caller that showed the key the cookie for its later calls. */
export function withCheckoutCookie<T extends NextResponse>(
  response: T,
  sessionId: string,
  proof: CheckoutProof,
): T {
  if (proof !== "key") return response;
  try {
    response.cookies.set({
      ...checkoutCookieOptions(sessionId),
      value: signCheckoutToken(sessionId),
    });
  } catch (err) {
    console.error("[checkout] session cookie unavailable:", err);
  }
  return response;
}

export function checkoutCookieOptions(sessionId: string) {
  return {
    name: COOKIE_NAME,
    httpOnly: true,
    sameSite: "strict" as const,
    secure: process.env.NODE_ENV === "production",
    // Scoped to this session's own endpoints (and their sub-paths, e.g.
    // /relay, /apply-coupon) so it is never sent for a different session.
    path: `/api/checkout/${sessionId}`,
    maxAge: Math.floor(TOKEN_TTL_MS / 1000),
  };
}
