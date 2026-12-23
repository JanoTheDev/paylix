import type { Metadata } from "next";
import { cookies } from "next/headers";
import { Ban, Clock, XCircle } from "lucide-react";
import { CheckoutClient } from "./checkout-client";
import { StateCard, TryAgain } from "./end-states";
import { KEY_COOKIE } from "./link-key";
import { describeCheckout, findCheckout } from "./load-checkout";

interface CheckoutPageProps {
  params: Promise<{ sessionId: string }>;
  searchParams: Promise<{ key?: string | string[] }>;
}

export async function generateMetadata({ params }: CheckoutPageProps): Promise<Metadata> {
  const row = await findCheckout((await params).sessionId);
  return {
    title: row ? `${row.product.name} · Checkout` : "Checkout",
    description: "Pay with your crypto wallet.",
    // The address holds the key to this checkout.
    referrer: "no-referrer",
  };
}

export default async function CheckoutPage({ params, searchParams }: CheckoutPageProps) {
  const { sessionId } = await params;
  const { key: rawKey } = await searchParams;
  // The page takes the key out of its address and leaves it here for a reload.
  const key = typeof rawKey === "string" ? rawKey : (await cookies()).get(KEY_COOKIE)?.value;

  const row = await findCheckout(sessionId);
  if (!row) {
    return (
      <StateCard
        icon={<XCircle size={40} strokeWidth={1.5} className="text-destructive" />}
        title="Checkout not found"
      >
        Check that you opened the whole link, or ask the shop for a new one.
      </StateCard>
    );
  }

  const checkout = await describeCheckout(row, key);
  if (!checkout) {
    return (
      <StateCard
        icon={<Ban size={40} strokeWidth={1.5} className="text-warning" />}
        title="This payment method is not available"
      >
        Nothing was charged. Please do not send any coins for this order, and ask the shop for
        another way to pay.
      </StateCard>
    );
  }
  const { change, state } = checkout;
  // Once paid, the old subscription has ended, and the page shows the payment.
  if (change?.refused && !["relaying", "completed", "expired"].includes(state.status)) {
    const { message, later } = change.refused;
    const Icon = later ? Clock : Ban;
    return (
      <StateCard
        icon={<Icon size={40} strokeWidth={1.5} className="text-warning" />}
        title={later ? "This change has to wait" : "This change is no longer possible"}
        actions={later && <TryAgain />}
      >
        {message} Nothing was charged.
      </StateCard>
    );
  }
  return <CheckoutClient checkout={checkout} checkoutKey={key ?? null} />;
}
