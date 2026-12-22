import { type Customer, customers } from "@paylix/db/schema";
import { eq } from "drizzle-orm";
import { NextResponse } from "next/server";
import { isUuid } from "@/app/api/_shared/pagination";
import { apiError } from "./api-error";
import { getClientIp } from "./client-ip";
import { db } from "./db";
import { PORTAL_SESSION_MS, signPortalToken, verifyPortalToken } from "./portal-tokens";
import { checkRateLimitAsync } from "./rate-limit";

/**
 * Signing in to the customer portal. A link carries a signed token once; the
 * browser swaps it for a cookie that no script can read, so the token does not
 * stay in the address bar, the history or a screenshot.
 */

/** One per customer: people buy from more than one shop on the same server. */
export const portalCookieName = (customerId: string) => `paylix_portal_${customerId}`;

export function setPortalCookie(response: NextResponse, customerId: string): void {
  response.cookies.set(
    portalCookieName(customerId),
    signPortalToken(customerId, PORTAL_SESSION_MS),
    {
      httpOnly: true,
      sameSite: "lax",
      secure: (process.env.BETTER_AUTH_URL ?? "").startsWith("https://"),
      path: "/",
      maxAge: PORTAL_SESSION_MS / 1000,
    },
  );
}

function readCookie(request: Request, name: string): string | null {
  for (const part of (request.headers.get("cookie") ?? "").split(";")) {
    const [key, ...value] = part.trim().split("=");
    if (key === name) return value.join("=");
  }
  return null;
}

export type PortalAuth =
  | { ok: true; customer: Customer }
  | { ok: false; response: NextResponse };

const REQUESTS_PER_MINUTE = 60;

async function tooMany(key: string): Promise<NextResponse | null> {
  const { ok, retryAfterMs } = await checkRateLimitAsync(key, REQUESTS_PER_MINUTE, 60_000);
  if (ok) return null;
  const seconds = Math.ceil((retryAfterMs ?? 0) / 1000);
  const response = apiError("rate_limited", `Too many requests. Try again in ${seconds}s.`, 429);
  response.headers.set("Retry-After", String(seconds));
  return response;
}

/**
 * Who is asking, from the cookie, or from `token` in the body for callers
 * without a browser. A deleted customer is refused unless `allowDeleted` is
 * set: they must still be able to stop paying, and nothing else.
 */
export async function requirePortalCustomer(
  request: Request,
  input: { customerId?: unknown; token?: unknown },
  options: { allowDeleted?: boolean } = {},
): Promise<PortalAuth> {
  // The same words for every reason, so nobody can find out which ids exist.
  const refused = (): PortalAuth => ({
    ok: false,
    response: apiError("invalid_token", "Your portal session has ended. Open the portal link again.", 401),
  });
  const { customerId } = input;
  const cookie =
    typeof customerId === "string" && isUuid(customerId)
      ? readCookie(request, portalCookieName(customerId))
      : null;
  const token = cookie ?? (typeof input.token === "string" ? input.token : "");
  const valid = typeof customerId === "string" && verifyPortalToken(token, customerId);

  const limited = await tooMany(valid ? `portal:${customerId}` : `portal-ip:${getClientIp(request)}`);
  if (limited) return { ok: false, response: limited };
  if (!valid) return refused();
  // Browsers send the cookie along from other sites of the same domain too.
  const from = request.headers.get("sec-fetch-site");
  if (cookie && request.method !== "GET" && from && from !== "same-origin") return refused();

  const [customer] = await db.select().from(customers).where(eq(customers.id, customerId));
  if (!customer || (customer.deletedAt && !options.allowDeleted)) return refused();
  return { ok: true, customer };
}
