import { z } from "zod";
import { apiError } from "@/lib/api-error";
import {
  couponFits,
  loadUsableCoupon,
  priceFor,
} from "@/lib/checkout-sessions";
import { canonicalCouponCode } from "@/lib/coupon-math";
import { withIdempotency } from "@/lib/idempotency";
import { checkRateLimitAsync, type RateLimitResult } from "@/lib/rate-limit";
import { readBodyText } from "@/lib/request-body";
import { limitVisitor } from "../../../_shared/client-ip";
import { parseJsonBody, parseWith } from "../../../_shared/http";
import { editAnswer, editSession, moneyOf, openForEdit, withHeaders } from "../edit-session";

const applySchema = z.object({ code: z.string().trim().min(2).max(40) });

/** The same words for an unknown and an unusable code, so nobody can go fishing. */
const COUPON_REJECTED = "That coupon code isn't valid for this checkout.";

function refuseOver(limit: Pick<RateLimitResult, "ok" | "retryAfterMs">) {
  if (limit.ok) return null;
  return apiError(
    "rate_limited",
    `Too many attempts. Retry in ${Math.ceil((limit.retryAfterMs ?? 0) / 1000)}s`,
    429,
  );
}

type Context = { params: Promise<{ id: string }> };

export async function POST(request: Request, { params }: Context) {
  const { id } = await params;
  const limited = refuseOver(await limitVisitor("coupon", request, 10));
  if (limited) return limited;
  const opened = await openForEdit(request, id);
  if (!opened.ok) return opened.response;
  const { session, product, proof } = opened;
  const sessionLimited = refuseOver(
    await checkRateLimitAsync(`coupon-session:${id}`, 10, 60_000),
  );
  if (sessionLimited) return sessionLimited;

  const scope = { organizationId: session.organizationId, livemode: session.livemode };
  const apply = async (rawBody: string): Promise<Response> => {
    const body = parseJsonBody(rawBody);
    if (!body.ok) return body.response;
    const parsed = parseWith(applySchema, body.data);
    if (!parsed.ok) return parsed.response;

    const coupon = await loadUsableCoupon(
      { code: canonicalCouponCode(parsed.data.code) },
      scope,
    );
    if (!coupon) return apiError("coupon_invalid", COUPON_REJECTED, 409);
    // A bill is paid as it was sent; the relay refuses any other amount.
    if (session.paymentRequestId) return apiError("coupon_invalid", COUPON_REJECTED, 409);
    if (session.replacesSubscriptionId && coupon.duration !== "forever") {
      return apiError("not_supported", "This code only works on a new subscription.", 409);
    }

    const edited = await editSession(id, async (current, tx) => {
      const { networkKey, tokenSymbol } = current;
      if (!networkKey || !tokenSymbol) {
        return {
          ok: false,
          code: "awaiting_currency",
          message: "Pick a currency before applying a coupon",
          status: 409,
        };
      }
      if (!couponFits(coupon, { ...current, networkKey, tokenSymbol })) {
        return {
          ok: false,
          code: "invalid_currency",
          message: `This code cannot be used when paying with ${tokenSymbol}.`,
          status: 409,
        };
      }
      const priced = await priceFor({
        product,
        networkKey,
        tokenSymbol,
        subtotal: current.subtotalAmount ?? current.amount,
        coupon,
        buyer: { country: current.buyerCountry, taxId: current.buyerTaxId },
        reader: tx,
      });
      if (!priced.ok) return priced;
      return { ok: true, patch: { ...priced.price, appliedCouponId: coupon.id } };
    });
    if (!edited.ok) return edited.response;

    return editAnswer(
      {
        ok: true,
        couponId: coupon.id,
        code: coupon.code,
        type: coupon.type,
        percentOff: coupon.percentOff,
        amountOffCents: coupon.amountOffCents,
        duration: coupon.duration,
        durationInCycles: coupon.durationInCycles,
        discountCents: edited.session.discountCents,
        ...moneyOf(edited.session),
      },
      id,
      proof,
    );
  };
  // The keys of a team are its own: a buyer could use up the shop's next one.
  // Applying a code twice changes nothing, so a buyer needs none.
  if (proof) {
    const body = await readBodyText(request);
    return body.ok ? apply(body.text) : body.response;
  }
  const response = await withIdempotency(request, scope, apply);
  return withHeaders(response, opened.rateLimitHeaders);
}

export async function DELETE(request: Request, { params }: Context): Promise<Response> {
  const { id } = await params;
  const limited = refuseOver(await limitVisitor("coupon", request, 10));
  if (limited) return limited;
  const opened = await openForEdit(request, id);
  if (!opened.ok) return opened.response;
  const sessionLimited = refuseOver(
    await checkRateLimitAsync(`coupon-session:${id}`, 10, 60_000),
  );
  if (sessionLimited) return sessionLimited;

  const edited = await editSession(id, async (current, tx) => {
    const { networkKey, tokenSymbol } = current;
    if (!networkKey || !tokenSymbol) return { ok: true, patch: { appliedCouponId: null } };
    const priced = await priceFor({
      product: opened.product,
      networkKey,
      tokenSymbol,
      subtotal: current.subtotalAmount ?? current.amount,
      coupon: null,
      buyer: { country: current.buyerCountry, taxId: current.buyerTaxId },
      reader: tx,
    });
    if (!priced.ok) return priced;
    return { ok: true, patch: { ...priced.price, appliedCouponId: null } };
  });
  if (!edited.ok) return edited.response;
  return withHeaders(
    editAnswer({ ok: true, ...moneyOf(edited.session) }, id, opened.proof),
    opened.rateLimitHeaders,
  );
}
