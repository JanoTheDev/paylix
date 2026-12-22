import { z } from "zod/v4";
import { apiError } from "@/lib/api-error";
import { mailPortalLinks } from "@/lib/portal-link";
import { checkRateLimitAsync } from "@/lib/rate-limit";
import { clientIp } from "../../_shared/client-ip";
import { apiOk, parseWith, readJsonBody } from "../../_shared/http";

const HOUR = 60 * 60 * 1000;
const schema = z.union([
  z.object({ customerId: z.string().uuid() }),
  z.object({ email: z.string().trim().max(254).email("Enter a valid email address.") }),
]);

/** Mails a new portal link. The answer is the same whether or not we know them. */
export async function POST(request: Request) {
  const body = await readJsonBody(request);
  if (!body.ok) return body.response;
  const parsed = parseWith(schema, body.data);
  if (!parsed.ok) return parsed.response;

  const who = parsed.data;
  const target = "email" in who ? who.email.toLowerCase() : who.customerId;
  // Behind an unknown proxy everybody would share one count.
  const ip = clientIp(request);
  const limits = await Promise.all([
    ip ? checkRateLimitAsync(`portal-link-ip:${ip}`, 20, HOUR) : { ok: true },
    checkRateLimitAsync(`portal-link:${target}`, 3, HOUR),
  ]);
  if (limits.some((limit) => !limit.ok)) {
    return apiError("rate_limited", "Too many links were requested. Try again in an hour.", 429);
  }
  // Not awaited: the time it takes would tell whether the customer exists.
  void mailPortalLinks(who);
  return apiOk();
}
