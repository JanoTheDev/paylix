import { z } from "zod";
import { apiError } from "@/lib/api-error";
import {
  couponFitsToken,
  couponFitsType,
  loadUsableCoupon,
  priceFor,
} from "@/lib/checkout-sessions";
import { canonicalCouponCode } from "@/lib/coupon-math";
import { withIdempotency } from "@/lib/idempotency";
import { checkRateLimitAsync } from "@/lib/rate-limit";
import { clientIpKey } from "../../../_shared/client-ip";
import { parseJsonBody, parseWith } from "../../../_shared/http";
import { editAnswer, editSession, moneyOf, openForEdit, withHeaders } from "../edit-session";

const applySchema = z.object({ code: z.string().trim().min(2).max(40) });

/** The same words for an unknown and an unusable code, so nobody can go fishing. */
const COUPON_REJECTED = "That coupon code isn't valid for this checkout.";

async function guardRate(key: string) {
  const limit = await checkRateLimitAsync(key, 10, 60_000);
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
  const limited = await guardRate(`coupon:${clientIpKey(request)}`);
  if (limited) return limited;
  const opened = await openForEdit(request, id);
  if (!opened.ok) return opened.response;
  const { session, product, proof } = opened;
  const sessionLimited = await guardRate(`coupon-session:${id}`);
  if (sessionLimited) return sessionLimited;

  const scope = { organizationId: session.organizationId, livemode: session.livemode };
  const response = await withIdempotency(request, scope, async (rawBody) => {
    const body = parseJsonBody(rawBody);
    if (!body.ok) return body.response;
    const parsed = parseWith(applySchema, body.data);
    if (!parsed.ok) return parsed.response;

    const coupon = await loadUsableCoupon(
      { code: canonicalCouponCode(parsed.data.code) },
      scope,
    );
    if (!coupon) return apiError("coupon_invalid", COUPON_REJECTED, 409);
    if (!couponFitsType(coupon, session.type)) {
      return apiError(
        "not_supported",
        "This code only works on one-time purchases.",
        409,
      );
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
      if (!couponFitsToken(coupon, networkKey, tokenSymbol)) {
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
  });
  return withHeaders(response, opened.rateLimitHeaders);
}

export async function DELETE(request: Request, { params }: Context): Promise<Response> {
  const { id } = await params;
  const limited = await guardRate(`coupon:${clientIpKey(request)}`);
  if (limited) return limited;
  const opened = await openForEdit(request, id);
  if (!opened.ok) return opened.response;
  const sessionLimited = await guardRate(`coupon-session:${id}`);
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
