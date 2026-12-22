import { invoices, merchantProfiles } from "@paylix/db/schema";
import { eq } from "drizzle-orm";
import { Ban, CheckCircle2, Clock, XCircle } from "lucide-react";
import type { Metadata } from "next";
import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { limitVisitor } from "@/app/api/_shared/client-ip";
import { tokenDecimalsFor } from "@/app/api/_shared/token-scale";
import { StateCard } from "@/app/checkout/[sessionId]/end-states";
import { TestBadge } from "@/app/checkout/[sessionId]/order-summary";
import { MonoText } from "@/components/mono-text";
import { Button } from "@/components/ui/button";
import { db } from "@/lib/db";
import { formatAmount, formatDate } from "@/lib/format";
import { findRequestByToken, isBeingPaid, openRequestCheckout } from "@/lib/payment-requests";
import { checkRateLimitAsync } from "@/lib/rate-limit";

export const metadata: Metadata = {
  title: "Your bill",
  robots: { index: false },
};

interface BillPageProps {
  params: Promise<{ token: string }>;
  searchParams: Promise<{ problem?: string }>;
}

/** Why the checkout did not open, in the payer's words. */
const PROBLEMS: Record<string, string> = {
  rate_limited: "Too many requests. Please wait a minute and try again.",
  fee_unavailable: "The payment network did not answer. Please try again in a moment.",
};
const DEFAULT_PROBLEM = "This bill can't be paid right now. Please contact whoever sent it.";

const visitor = async () => new Request("http://bill", { headers: await headers() });

/** Behind a press of the button: opening the page must not make checkouts. */
async function pay(formData: FormData) {
  "use server";
  const token = String(formData.get("token") ?? "");
  const bill = await findRequestByToken(token);
  // The page says what became of the bill.
  if (bill?.status !== "open") redirect(`/r/${encodeURIComponent(token)}`);
  const limits = [
    await limitVisitor("bill-pay", await visitor(), 30),
    await checkRateLimitAsync(`bill-pay:${bill.id}`, 30, 60_000),
  ];
  const opened = limits.every((limit) => limit.ok) ? await openRequestCheckout(bill) : null;
  if (!opened?.ok) redirect(`/r/${token}?problem=${opened?.code ?? "rate_limited"}`);
  redirect(opened.path);
}

function Row({ label, value, strong }: { label: string; value: string; strong?: boolean }) {
  return (
    <div className="flex items-baseline justify-between gap-4">
      <dt className={strong ? "font-medium" : "text-muted-foreground"}>{label}</dt>
      <dd>
        <MonoText className={strong ? "font-semibold" : undefined}>{value}</MonoText>
      </dd>
    </div>
  );
}

export default async function BillPage({ params, searchParams }: BillPageProps) {
  const { token } = await params;
  const { problem } = await searchParams;
  if (!(await limitVisitor("bill", await visitor(), 120)).ok) {
    return (
      <StateCard
        icon={<Clock size={40} strokeWidth={1.5} className="text-warning" />}
        title="Too many requests"
      >
        Please wait a minute and try again.
      </StateCard>
    );
  }
  const bill = await findRequestByToken(token);
  if (!bill) {
    return (
      <StateCard
        icon={<XCircle size={40} strokeWidth={1.5} className="text-destructive" />}
        title="Bill not found"
      >
        Check that you opened the whole link, or ask whoever sent it for a new one.
      </StateCard>
    );
  }
  if (bill.status === "void") {
    return (
      <StateCard
        icon={<Ban size={40} strokeWidth={1.5} className="text-warning" />}
        title="This bill was withdrawn"
      >
        There is nothing to pay. If you did not expect that, contact whoever sent it.
      </StateCard>
    );
  }

  const [[profile], [invoice], beingPaid] = await Promise.all([
    db
      .select({
        legalName: merchantProfiles.legalName,
        logoUrl: merchantProfiles.logoUrl,
        supportEmail: merchantProfiles.supportEmail,
      })
      .from(merchantProfiles)
      .where(eq(merchantProfiles.organizationId, bill.organizationId)),
    bill.paymentId
      ? db
          .select({ hostedToken: invoices.hostedToken })
          .from(invoices)
          .where(eq(invoices.paymentId, bill.paymentId))
      : [],
    bill.status === "open" && isBeingPaid(bill.id),
  ]);
  const money = { decimals: tokenDecimalsFor(bill.networkKey, bill.tokenSymbol) ?? 0, symbol: bill.tokenSymbol };
  const total = formatAmount(bill.amount, money);
  const overdue = bill.status === "open" && bill.dueAt !== null && bill.dueAt.getTime() < Date.now();

  return (
    <main className="w-full max-w-[560px] rounded-xl border border-border bg-surface-1 p-6 sm:p-8">
      {/* The page follows a payment to its end without a click. */}
      {beingPaid && <meta httpEquiv="refresh" content="5" />}
      <div className="flex flex-wrap items-center gap-3">
        {profile?.logoUrl && (
          // biome-ignore lint/performance/noImgElement: a merchant's logo can come from any site.
          <img src={profile.logoUrl} alt="" className="h-8 w-auto" />
        )}
        <h1 className="text-base font-semibold">
          {profile?.legalName ? `Bill from ${profile.legalName}` : "Your bill"}
        </h1>
        {!bill.livemode && <TestBadge />}
      </div>
      {bill.recipientName && (
        <p className="mt-1 text-sm break-words text-muted-foreground">For {bill.recipientName}</p>
      )}
      <p className="mt-6">
        <MonoText className="break-words text-3xl font-semibold tracking-[-0.3px]">{total}</MonoText>
      </p>
      {bill.dueAt && bill.status === "open" && (
        <p className={overdue ? "mt-2 text-sm text-warning" : "mt-2 text-sm text-muted-foreground"}>
          {overdue ? "Was due on" : "Due on"} {formatDate(bill.dueAt)}
        </p>
      )}

      <ul className="mt-6 space-y-3 border-t border-border pt-4 text-sm">
        {bill.lines.map((line, i) => (
          // biome-ignore lint/suspicious/noArrayIndexKey: the lines never move.
          <li key={i} className="flex items-baseline justify-between gap-4">
            <span className="min-w-0 break-words">
              {line.description}
              {line.quantity > 1 && (
                <span className="block text-xs text-muted-foreground">
                  {line.quantity.toLocaleString("en-US")} × {formatAmount(line.unitAmount, money)}
                </span>
              )}
            </span>
            <MonoText className="shrink-0">
              {formatAmount(BigInt(line.unitAmount) * BigInt(line.quantity), money)}
            </MonoText>
          </li>
        ))}
      </ul>
      <dl className="mt-4 space-y-2 border-t border-border pt-4 text-sm">
        {bill.taxAmount !== null && (
          <>
            <Row label="Subtotal" value={formatAmount(bill.subtotalAmount, money)} />
            <Row label={bill.taxLabel ?? "Tax"} value={formatAmount(bill.taxAmount, money)} />
          </>
        )}
        <Row label="Total" value={total} strong />
      </dl>
      {bill.note && (
        <p className="mt-6 text-sm leading-relaxed break-words whitespace-pre-line text-muted-foreground">
          {bill.note}
        </p>
      )}

      <div className="mt-8">
        {bill.status === "paid" ? (
          <>
            <p role="status" className="flex items-center gap-2 text-sm font-medium text-success">
              <CheckCircle2 size={18} />
              Paid{bill.paidAt ? ` on ${formatDate(bill.paidAt)}` : ""}
            </p>
            {invoice && (
              <Button variant="outline" size="xl" className="mt-4 w-full" asChild>
                <a href={`/i/${invoice.hostedToken}`}>Invoice and receipt</a>
              </Button>
            )}
          </>
        ) : beingPaid ? (
          <p role="status" className="flex items-center gap-2 text-sm">
            <Clock size={18} className="text-info" />
            Your payment is on its way. This page updates by itself.
          </p>
        ) : (
          <form action={pay}>
            <input type="hidden" name="token" value={token} />
            {problem && (
              <p role="alert" className="mb-4 text-sm text-destructive">
                {Object.hasOwn(PROBLEMS, problem) ? PROBLEMS[problem] : DEFAULT_PROBLEM}
              </p>
            )}
            <Button type="submit" size="xl" className="w-full">
              Pay {total}
            </Button>
          </form>
        )}
      </div>
      {profile?.supportEmail && (
        <p className="mt-6 text-center text-xs text-muted-foreground">
          Questions? Write to{" "}
          <a href={`mailto:${profile.supportEmail}`} className="underline underline-offset-4">
            {profile.supportEmail}
          </a>
        </p>
      )}
    </main>
  );
}
