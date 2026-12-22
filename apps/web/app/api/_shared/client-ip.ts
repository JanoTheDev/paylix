/**
 * Client IP extraction that isn't trivially spoofable.
 *
 * `x-forwarded-for` is a list the client can seed, so the *leftmost* entry —
 * which 12 call sites used — is attacker-controlled. `getClientIp` counts in
 * from the right using `TRUSTED_PROXY_HOPS`.
 */

import { getClientIp } from "@/lib/client-ip";
import { checkRateLimitAsync, type RateLimitResult } from "@/lib/rate-limit";

/** Rate-limit bucket. Never empty; falls back to `"unknown"`. */
export const clientIpKey = getClientIp;

/**
 * A limit per visitor, next to one per checkout or link. Without a trusted
 * proxy every visitor is "unknown", and one of them could shut out the rest, so
 * then only the other limit counts.
 */
export async function limitVisitor(
  name: string,
  request: Request,
  max: number,
): Promise<Pick<RateLimitResult, "ok" | "retryAfterMs">> {
  const ip = getClientIp(request);
  return ip === "unknown" ? { ok: true } : checkRateLimitAsync(`${name}:${ip}`, max, 60_000);
}

/** Audit-log form: `null` rather than the `"unknown"` sentinel. */
export function clientIp(request: Request): string | null {
  const ip = getClientIp(request);
  return ip === "unknown" ? null : ip;
}
