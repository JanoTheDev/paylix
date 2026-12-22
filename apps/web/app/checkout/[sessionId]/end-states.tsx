"use client";

// Used by the server page: without the line above, Button takes all of radix-ui into the browser.
import type { ReactNode } from "react";
import { CheckCircle2, Clock } from "lucide-react";
import { Button } from "@/components/ui/button";
import { formatAmount, formatDateTime } from "@/lib/format";
import { chargeText, TestBadge } from "./order-summary";
import type { Checkout } from "./types";

/** One message in the middle of the page, with what to do next below it. */
export function StateCard({
  icon,
  title,
  children,
  actions,
}: {
  icon: ReactNode;
  title: string;
  children: ReactNode;
  actions?: ReactNode;
}) {
  return (
    <div className="w-full max-w-[480px] rounded-xl border border-border bg-surface-1 p-8 text-center">
      <div className="mb-3 flex justify-center">{icon}</div>
      <h1 className="mb-2 text-xl font-semibold tracking-tight">{title}</h1>
      <div className="text-sm leading-relaxed text-foreground-muted">{children}</div>
      {actions && <div className="mt-6 flex flex-col gap-3">{actions}</div>}
    </div>
  );
}

export function CompletedCard({
  checkout,
  portalUrl,
  redirecting,
}: {
  checkout: Checkout;
  portalUrl: string | null;
  redirecting: boolean;
}) {
  const { token, type, state, trialEndsAt, successUrl, change } = checkout;
  const isSubscription = type === "subscription";
  const total = token && formatAmount(state.amount, token);
  let title = "Payment confirmed";
  let text = total ? `Your payment of ${total} has arrived.` : "Your payment has arrived.";
  if (trialEndsAt) {
    title = change ? "Your change is confirmed" : "Your free trial has started";
    text = `Nothing was charged. The first payment${total ? ` of ${total}` : ""} is taken on ${formatDateTime(trialEndsAt)}, unless you cancel before.`;
  } else if (isSubscription) {
    title = "Your subscription is active";
    text = token
      ? `The first payment has arrived. You pay ${chargeText(checkout, token)} until you cancel.`
      : "The first payment has arrived.";
  }
  return (
    <StateCard
      icon={<CheckCircle2 size={40} strokeWidth={1.5} className="text-success" />}
      title={title}
      actions={
        (successUrl || portalUrl) && (
          <>
            {successUrl && (
              <Button size="xl" asChild>
                <a href={successUrl}>Return to shop</a>
              </Button>
            )}
            {portalUrl && (
              <Button variant="outline" size="xl" asChild>
                <a href={portalUrl}>
                  {isSubscription ? "Manage subscription" : "View purchase history"}
                </a>
              </Button>
            )}
          </>
        )
      }
    >
      <p role="status">{text}</p>
      {redirecting && <p className="mt-2 text-xs">Taking you back to the shop…</p>}
      {!checkout.livemode && (
        <p className="mt-3">
          <TestBadge />
        </p>
      )}
    </StateCard>
  );
}

export function ExpiredCard({ checkout }: { checkout: Checkout }) {
  if (checkout.bill) {
    const paid = checkout.bill === "paid";
    return (
      <StateCard
        icon={
          paid ? (
            <CheckCircle2 size={40} strokeWidth={1.5} className="text-success" />
          ) : (
            <Clock size={40} strokeWidth={1.5} className="text-warning" />
          )
        }
        title={paid ? "This bill is already paid" : "This bill was withdrawn"}
      >
        There is nothing to pay.
      </StateCard>
    );
  }
  return (
    <StateCard
      icon={<Clock size={40} strokeWidth={1.5} className="text-warning" />}
      title="This checkout has expired"
      actions={
        <>
          <Button size="xl" asChild>
            <a href={`/checkout/restart/${checkout.id}`}>Start again</a>
          </Button>
          {checkout.cancelUrl && (
            <Button variant="outline" size="xl" asChild>
              <a href={checkout.cancelUrl}>Back to shop</a>
            </Button>
          )}
        </>
      }
    >
      Nothing was charged. You can start a new checkout for {checkout.product.name}.
    </StateCard>
  );
}
