import { MonoText } from "@/components/mono-text";
import { Badge } from "@/components/ui/badge";
import { intervalToSeconds } from "@/lib/billing-intervals";
import { formatAmount } from "@/lib/format";
import { subscriptionTerms } from "@/lib/typed-data";
import type { Checkout, CheckoutToken } from "./types";

/** The contract counts days, not calendar months, so that is what buyers read. */
export function everyText(interval: string | null): string {
  const seconds = intervalToSeconds(interval);
  if (seconds < 86_400) return "every minute";
  return `every ${seconds / 86_400} days`;
}

/** What the contract is told about a subscription's price. */
export function termsOf({ type, state, coupon }: Checkout) {
  return subscriptionTerms(
    {
      amount: BigInt(state.amount),
      subtotalAmount: state.subtotalAmount === null ? null : BigInt(state.subtotalAmount),
      taxRateBps: state.taxRateBps,
    },
    // A single payment is signed for its total: only a subscription has later ones.
    type === "subscription" && state.discountAmount !== null ? coupon : null,
  );
}

/** "10.00 USDC every 30 days", and what follows when a coupon runs out. */
export function chargeText(checkout: Checkout, token: CheckoutToken): string {
  const { amount, discount } = termsOf(checkout);
  const every = everyText(checkout.product.billingInterval);
  if (!discount) return `${formatAmount(amount, token)} ${every}`;
  const first = formatAmount(amount - discount.amount, token);
  const cycles =
    discount.cycles === 1n ? "the first payment" : `each of the first ${discount.cycles} payments`;
  return `${first} for ${cycles}, then ${formatAmount(amount, token)} ${every}`;
}

export function TestBadge() {
  return (
    <Badge variant="outline" className="border-warning-border bg-warning-muted text-warning">
      Test mode
    </Badge>
  );
}

function Row({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="flex items-baseline justify-between gap-4">
      <dt className="text-muted-foreground">{label}</dt>
      <dd>
        <MonoText>{children}</MonoText>
      </dd>
    </div>
  );
}

export function OrderSummary({
  checkout,
  trialOffered,
}: {
  checkout: Checkout;
  trialOffered: boolean;
}) {
  const { product, state, token, type, quantity } = checkout;
  const { subtotalAmount, discountAmount, taxAmount } = state;
  const isSubscription = type === "subscription";
  const hasParts = subtotalAmount !== null && (discountAmount !== null || taxAmount !== null);

  return (
    <div className="p-6 sm:p-8 lg:border-r lg:border-border">
      <div className="flex flex-wrap items-center gap-2">
        <h1 className="text-xl font-semibold tracking-[-0.4px]">{product.name}</h1>
        {trialOffered ? (
          <Badge variant="outline" className="border-info-border bg-info-muted text-info">
            Free trial
          </Badge>
        ) : (
          isSubscription && <Badge variant="default">Subscription</Badge>
        )}
        {!checkout.livemode && <TestBadge />}
      </div>

      {product.description && (
        <p className="mt-2 text-sm leading-relaxed text-muted-foreground">{product.description}</p>
      )}

      {token ? (
        <>
          <p className="mt-6" aria-live="polite">
            <MonoText className="break-words text-3xl font-semibold tracking-[-0.3px]">
              {formatAmount(state.amount, token)}
            </MonoText>
          </p>
          {isSubscription && (
            <p className="mt-2 text-sm text-muted-foreground">
              {trialOffered
                ? `Free for ${product.trialLabel}, then ${chargeText(checkout, token)}.`
                : `${chargeText(checkout, token)}, until you cancel.`}
            </p>
          )}
          {(hasParts || quantity > 1) && (
            <dl className="mt-6 space-y-2 border-t border-border pt-4 text-sm">
              {quantity > 1 && <Row label="Quantity">{quantity}</Row>}
              {hasParts && (
                <>
                  <Row label="Price">{formatAmount(subtotalAmount, token)}</Row>
                  {discountAmount !== null && (
                    <Row label="Discount">{formatAmount(-BigInt(discountAmount), token)}</Row>
                  )}
                  {taxAmount !== null && (
                    <Row label={state.taxLabel ?? "Tax"}>{formatAmount(taxAmount, token)}</Row>
                  )}
                  <Row label="Total">{formatAmount(state.amount, token)}</Row>
                </>
              )}
            </dl>
          )}
        </>
      ) : (
        <p className="mt-6 text-sm text-muted-foreground">Choose a coin to see the price.</p>
      )}

      {checkout.cancelUrl && (
        <p className="mt-6 text-sm">
          <a
            href={checkout.cancelUrl}
            className="text-muted-foreground underline-offset-4 hover:text-foreground hover:underline"
          >
            Back to shop
          </a>
        </p>
      )}
    </div>
  );
}
