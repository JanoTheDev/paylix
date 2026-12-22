import { paymentLinks } from "@paylix/db/schema";
import { eq } from "drizzle-orm";
import { Ban, Clock } from "lucide-react";
import { headers } from "next/headers";
import { redirect } from "next/navigation";
import type { ReactNode } from "react";
import { limitVisitor } from "@/app/api/_shared/client-ip";
import { isUuid } from "@/app/api/_shared/pagination";
import {
  type CheckoutFailure,
  checkoutPath,
  createCheckoutSession,
} from "@/lib/checkout-sessions";
import { db } from "@/lib/db";
import { checkRateLimitAsync } from "@/lib/rate-limit";

const SESSION_TTL_MS = 30 * 60 * 1000;

interface PayPageProps {
  params: Promise<{ linkId: string }>;
}

function ExpiredCard({
  title,
  description,
  icon,
}: {
  title: string;
  description: string;
  icon?: ReactNode;
}) {
  return (
    <div className="w-full max-w-[480px] rounded-xl border border-border bg-surface-1 p-8 text-center">
      <div className="mb-3 flex justify-center">
        {icon ?? <Clock size={40} strokeWidth={1.5} className="text-warning" />}
      </div>
      <h1 className="mb-2 text-xl font-semibold tracking-tight">{title}</h1>
      <p className="text-sm leading-relaxed text-foreground-muted">{description}</p>
    </div>
  );
}

/** What a buyer sees. The merchant's side of the reason stays out of it. */
function ProblemCard({ problem }: { problem: CheckoutFailure }) {
  switch (problem.code) {
    case "link_exhausted":
      return (
        <ExpiredCard
          title="Link used up"
          description="This payment link has been paid as often as it can be."
        />
      );
    case "network_unavailable":
      return (
        <ExpiredCard
          icon={<Ban size={40} strokeWidth={1.5} className="text-warning" />}
          title="This payment method is unavailable"
          description="Nothing was charged. Please ask the merchant for another way to pay."
        />
      );
    case "fee_unavailable":
      return (
        <ExpiredCard
          title="Please try again"
          description="The payment network did not answer. Reload this page in a moment."
        />
      );
    case "not_found":
    case "product_inactive":
      return (
        <ExpiredCard
          title="Link expired"
          description="The linked product is no longer available."
        />
      );
    case "price_not_available":
    case "no_active_prices":
      return (
        <ExpiredCard
          title="Link expired"
          description="The price for this link is no longer active."
        />
      );
    default:
      return (
        <ExpiredCard
          title="Link unavailable"
          description="The merchant cannot take payments through this link right now."
        />
      );
  }
}

export default async function PayPage({ params }: PayPageProps) {
  const { linkId } = await params;

  const visitor = new Request("http://pay", { headers: await headers() });
  const limits = [
    await limitVisitor("pay", visitor, 60),
    ...(isUuid(linkId) ? [await checkRateLimitAsync(`pay-link:${linkId}`, 600, 60_000)] : []),
  ];
  if (limits.some((limit) => !limit.ok)) {
    return (
      <ExpiredCard
        title="Too many requests"
        description="Please wait a minute and try again."
      />
    );
  }

  const [link] = isUuid(linkId)
    ? await db.select().from(paymentLinks).where(eq(paymentLinks.id, linkId)).limit(1)
    : [];
  if (!link?.isActive) {
    return (
      <ExpiredCard
        title="Link expired"
        description="This payment link is no longer available."
      />
    );
  }

  // A visit makes a session but uses up nothing: only payments count.
  const created = await createCheckoutSession({
    organizationId: link.organizationId,
    livemode: link.livemode,
    productId: link.productId,
    currency:
      link.networkKey && link.tokenSymbol
        ? { networkKey: link.networkKey, tokenSymbol: link.tokenSymbol }
        : null,
    customerId: link.customerId,
    metadata: link.metadata ?? {},
    paymentLinkId: link.id,
    ttlMs: SESSION_TTL_MS,
  });
  if (!created.ok) return <ProblemCard problem={created} />;
  redirect(checkoutPath(created.session));
}
