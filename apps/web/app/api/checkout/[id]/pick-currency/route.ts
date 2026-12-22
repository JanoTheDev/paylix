import { coupons } from "@paylix/db/schema";
import { eq } from "drizzle-orm";
import { z } from "zod";
import { apiError } from "@/lib/api-error";
import { couponFits, priceFor, quoteCurrency } from "@/lib/checkout-sessions";
import { checkRateLimitAsync } from "@/lib/rate-limit";
import { limitVisitor } from "../../../_shared/client-ip";
import { parseWith, readJsonBody } from "../../../_shared/http";
import { editAnswer, editSession, failed, moneyOf, openForEdit } from "../edit-session";

const pickCurrencySchema = z.object({
  networkKey: z.string().trim().min(1).max(64),
  tokenSymbol: z.string().trim().min(1).max(32),
});

const tooMany = () =>
  apiError("rate_limited", "Too many requests. Please wait a minute.", 429);

/**
 * Fixes the currency of a session, or changes it while nothing is being paid.
 * This is the moment of the quote: price, payout wallet and fee ceiling are
 * read again and stored together with the choice.
 */
export async function POST(
  request: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  const { id } = await params;
  const limit = await limitVisitor("pick-currency", request, 30);
  if (!limit.ok) return tooMany();

  const rawBody = await readJsonBody(request);
  if (!rawBody.ok) return rawBody.response;
  const parsed = parseWith(pickCurrencySchema, rawBody.data);
  if (!parsed.ok) return parsed.response;

  const opened = await openForEdit(request, id);
  if (!opened.ok) return opened.response;
  const { product, proof } = opened;
  const sessionLimit = await checkRateLimitAsync(`pick-currency-session:${id}`, 20, 60_000);
  if (!sessionLimit.ok) return tooMany();

  // Asks the chain, so it happens before the row is locked.
  const quoted = await quoteCurrency(product, parsed.data);
  if (!quoted.ok) return failed(quoted);
  const { merchantWallet, maxFeeBps } = quoted.quote;
  const { networkKey, tokenSymbol } = parsed.data;
  const amount = quoted.price?.amount;
  if (amount === undefined) throw new Error("A chosen currency always has a price");

  const edited = await editSession(id, async (session, tx) => {
    // The coupon stays when it also works in the new currency.
    const [applied] = session.appliedCouponId
      ? await tx.select().from(coupons).where(eq(coupons.id, session.appliedCouponId))
      : [];
    const coupon =
      applied && couponFits(applied, { ...session, networkKey, tokenSymbol }) ? applied : null;
    const priced = await priceFor({
      product,
      networkKey,
      tokenSymbol,
      subtotal: amount * BigInt(session.quantity),
      coupon,
      buyer: { country: session.buyerCountry, taxId: session.buyerTaxId },
      reader: tx,
    });
    if (!priced.ok) return priced;
    return {
      ok: true,
      patch: {
        ...priced.price,
        status: "active",
        networkKey,
        tokenSymbol,
        merchantWallet,
        maxFeeBps,
        appliedCouponId: coupon?.id ?? null,
      },
    };
  });
  if (!edited.ok) return edited.response;

  return editAnswer(
    {
      sessionId: id,
      status: edited.session.status,
      networkKey,
      tokenSymbol,
      maxFeeBps,
      ...moneyOf(edited.session),
    },
    id,
    proof,
  );
}
