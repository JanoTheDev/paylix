import { NextResponse } from "next/server";
import { apiError } from "@/lib/api-error";
import { apiRoute } from "@/lib/api-route";
import { createCheckoutSchema } from "@/lib/api-schemas/checkout";
import { createCheckoutSession } from "@/lib/checkout-sessions";
import { withIdempotency } from "@/lib/idempotency";
import { parseJsonBody } from "../_shared/http";

const CHECKOUT_TTL_MS = 30 * 60 * 1000;

function trialEnd(product: {
  type: string;
  trialDays: number | null;
  trialMinutes: number | null;
}): string | null {
  const minutes = product.trialMinutes || (product.trialDays ?? 0) * 24 * 60;
  if (product.type !== "subscription" || minutes <= 0) return null;
  return new Date(Date.now() + minutes * 60_000).toISOString();
}

export const POST = apiRoute({ allowKey: true }, async (request, caller) => {
  // The cross-site check skips /api/checkout, so a cookie must not count here.
  if (!caller.apiKeyId) {
    return apiError("unauthorized", "A secret API key is required", 401);
  }
  return withIdempotency(request, caller, async (rawBody) => {
    const body = parseJsonBody(rawBody);
    if (!body.ok) return body.response;
    const parsed = createCheckoutSchema.safeParse(body.data);
    if (!parsed.success) {
      return apiError(
        "validation_failed",
        parsed.error.issues.map((i) => i.message).join("; "),
      );
    }
    const { networkKey, tokenSymbol, ...data } = parsed.data;
    if (!networkKey !== !tokenSymbol) {
      return apiError(
        "invalid_request",
        "networkKey and tokenSymbol must both be provided when pre-locking",
      );
    }

    const created = await createCheckoutSession({
      ...data,
      organizationId: caller.organizationId,
      livemode: caller.livemode,
      currency: networkKey && tokenSymbol ? { networkKey, tokenSymbol } : null,
      ttlMs: CHECKOUT_TTL_MS,
    });
    if (!created.ok) return apiError(created.code, created.message, created.status);

    const { session, url, product } = created;
    return NextResponse.json(
      {
        checkoutUrl: url,
        checkoutId: session.id,
        // When the trial ends if the buyer starts it now; it starts at signing.
        trialEndsAt: trialEnd(product),
        // Deprecated: this is the checkout's id, kept for older clients. The
        // subscription gets its own id when the buyer has signed.
        subscriptionId: session.type === "subscription" ? session.id : undefined,
      },
      { status: 201 },
    );
  });
});
