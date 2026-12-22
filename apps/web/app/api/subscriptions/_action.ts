import { subscriptions } from "@paylix/db/schema";
import { NextResponse } from "next/server";
import { apiError } from "@/lib/api-error";
import { apiRoute } from "@/lib/api-route";
import type { CheckoutFailure } from "@/lib/checkout-sessions";
import { withIdempotency } from "@/lib/idempotency";
import { orgScope } from "@/lib/org-scope";
import type { Caller, OrgRole } from "@/lib/require-active-org";
import type { Access } from "@/lib/subscription-actions";
import { clientIp } from "../_shared/client-ip";
import { parseJsonBody } from "../_shared/http";

export function merchantAccess(request: Request, caller: Caller): Access {
  return {
    by: "merchant",
    owns: orgScope(subscriptions, caller),
    userId: caller.userId,
    apiKeyId: caller.apiKeyId,
    ipAddress: clientIp(request),
  };
}

/**
 * POST /api/subscriptions/{id}/<action>, for the dashboard and a secret key.
 * `run` answers what went wrong or a success, and `answer` says it as JSON.
 */
export function merchantAction<T extends { ok: true }>(
  options: { roles?: readonly OrgRole[] },
  run: (
    access: Access,
    id: string,
    body: unknown,
    caller: Caller,
  ) => Promise<T | CheckoutFailure | NextResponse>,
  answer: (result: T) => object = () => ({ success: true }),
  status = 200,
) {
  return apiRoute<{ id: string }>({ allowKey: true, ...options }, (request, caller, { id }) =>
    withIdempotency(request, caller, async (rawBody) => {
      const body = parseJsonBody(rawBody);
      if (!body.ok) return body.response;
      const result = await run(merchantAccess(request, caller), id, body.data ?? {}, caller);
      if (result instanceof NextResponse) return result;
      return result.ok
        ? NextResponse.json(answer(result), { status })
        : apiError(result.code, result.message, result.status);
    }),
  );
}
