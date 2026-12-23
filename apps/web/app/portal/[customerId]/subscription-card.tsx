"use client";

import dynamic from "next/dynamic";
import { type ReactNode, useEffect, useState } from "react";
import { toast } from "sonner";
import { AddressText } from "@/components/paykit/address-text";
import { ConfirmDialog } from "@/components/paykit/confirm-dialog";
import { StatusBadge, type StatusKind } from "@/components/paykit/status-badge";
import { Button } from "@/components/ui/button";
import { formatInterval } from "@/lib/billing-intervals";
import { errorMessage } from "@/lib/error-message";
import { formatDate, formatDateTime } from "@/lib/format";
import { loadAgain } from "@/lib/load-again";
import { ChangePlanDialog } from "./change-plan-dialog";
import type { PortalSubscription } from "./load-portal";
import { portalFetch } from "./portal-api";

/** The wallet kit is most of the page's weight, so it comes with the click. */
const BackupWallet = dynamic(() => loadAgain(() => import("./backup-wallet")), { ssr: false });

const PROBLEMS: Record<string, string> = {
  insufficient_funds: "There was not enough money in the wallet.",
  insufficient_balance: "There was not enough money in the wallet.",
  allowance_too_low: "The wallet no longer allows this payment.",
  allowance_revoked: "The wallet no longer allows this payment.",
  token_blocked: "The coin's issuer refused the payment.",
  permit_expired: "Your signature has expired.",
  intent_schema_outdated: "What you signed is no longer valid.",
  nonce_drift: "Something else you signed has replaced the signature for this payment.",
};
/** More money in the wallet solves these; the others above need a new signature. */
const MONEY_HELPS = ["insufficient_funds", "insufficient_balance"];

function whatToDo(problem: string, price: string | null): string {
  if (MONEY_HELPS.includes(problem) && price) {
    return `Add at least ${price} to the wallet and press “Pay now”, or sign again, also with another wallet.`;
  }
  return mustSign(problem)
    ? "Sign again to keep the subscription, also with another wallet."
    : "Press “Pay now” to try again, or sign again, also with another wallet.";
}

const mustSign = (problem: string) => problem in PROBLEMS && !MONEY_HELPS.includes(problem);

interface CardProps {
  sub: PortalSubscription;
  customerId: string;
  shop: string;
  /** For a deleted customer: nothing but Cancel. */
  cancelOnly: boolean;
  onChanged: () => void;
}

type Open = null | "end" | "now" | "trial" | "pause" | "resume" | "plan" | "wallet" | "backup";

export function SubscriptionCard({ sub, customerId, shop, cancelOnly, onChanged }: CardProps) {
  const [open, setOpen] = useState<Open>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [paying, setPaying] = useState(false);
  const close = () => setOpen(null);
  const { status } = sub;
  const isTrial = status === "trialing";
  const failed = status === "past_due" || status === "trial_conversion_failed";
  const settled = !sub.beingCancelled && !sub.isGift;
  const running = settled && (status === "active" || isTrial);
  const canChange = running && !cancelOnly && !sub.cancelAtPeriodEnd && sub.canChange;
  const mayEndLater = settled && status === "active" && !sub.cancelAtPeriodEnd;
  const nextCharge = isTrial ? sub.trialEndsAt : sub.nextChargeDate;

  // "Pay now" only asks for the payment. Look for it until it is there; after
  // two minutes it has failed again, and the buttons come back.
  useEffect(() => {
    if (!paying || !failed) return;
    const timer = setInterval(onChanged, 5000);
    return () => clearInterval(timer);
  }, [paying, failed, onChanged]);
  useEffect(() => {
    if (!paying) return;
    const timer = setTimeout(() => setPaying(false), 120_000);
    return () => clearTimeout(timer);
  }, [paying]);

  async function post(action: string, done: string) {
    await portalFetch(action, { customerId, subscriptionId: sub.id });
    toast.success(done);
    onChanged();
  }

  /** For the buttons without a dialog. */
  async function run(name: string, work: () => Promise<unknown>) {
    if (busy) return;
    setBusy(name);
    try {
      await work();
    } catch (err) {
      toast.error(errorMessage(err, "That did not work. Please try again."));
    } finally {
      setBusy(null);
    }
  }

  /** The new subscription is signed on the checkout page. */
  async function toCheckout(productId?: string) {
    const { checkoutUrl } = await portalFetch<{ checkoutUrl: string }>("change-subscription", {
      customerId,
      subscriptionId: sub.id,
      productId,
    });
    window.location.assign(checkoutUrl);
  }

  const button = (label: string, target: Open, variant: "outline" | "ghost" = "outline") => (
    <Button variant={variant} size="sm" onClick={() => setOpen(target)}>
      {label}
    </Button>
  );

  return (
    <li className="flex flex-col gap-4 rounded-lg border border-border bg-surface-1 p-5">
      <div className="flex flex-wrap items-start justify-between gap-x-6 gap-y-2">
        <div className="flex flex-wrap items-center gap-3">
          <h3 className="text-base font-semibold">{sub.productName}</h3>
          <StatusBadge
            {...({
              kind: "subscription",
              status: status === "active" && sub.cancelAtPeriodEnd ? "cancelled_in_period" : status,
            } as StatusKind)}
          />
        </div>
        {sub.price && !sub.isGift && (
          <p className="text-sm">
            <span className="font-mono tabular-nums">{sub.price}</span>{" "}
            <span className="text-foreground-muted">{formatInterval(sub.billingInterval)}</span>
          </p>
        )}
      </div>

      <dl className="grid gap-x-6 gap-y-3 text-sm sm:grid-cols-2">
        {running && nextCharge && (
          <Fact label={factLabel(sub)}>{isTrial ? formatDateTime(nextCharge) : formatDate(nextCharge)}</Fact>
        )}
        {sub.isGift && status === "active" && sub.giftExpiresAt && (
          <Fact label="A gift until">{formatDate(sub.giftExpiresAt)}</Fact>
        )}
        {!sub.isGift && (
          <Fact label="Paid from">
            <AddressText address={sub.wallet} networkKey={sub.networkKey} link />
          </Fact>
        )}
      </dl>

      {sub.beingCancelled && status !== "cancelled" && (
        <Notice>This subscription is being cancelled. No more money is taken.</Notice>
      )}
      {settled && failed && paying && (
        <Notice title="Your payment is being taken">
          <p>This takes a minute or two. You can leave this page, or wait here until it has arrived.</p>
        </Notice>
      )}
      {settled && failed && !paying && (
        <Notice tone="warning" title="Your last payment failed">
          <p>
            {PROBLEMS[sub.problem ?? ""] ?? "The payment could not be taken."}{" "}
            {whatToDo(sub.problem ?? "", sub.price)}
          </p>
          {!cancelOnly && (
            <div className="mt-3 flex flex-wrap gap-2">
              {!mustSign(sub.problem ?? "") && (
                <Button
                  size="sm"
                  disabled={busy !== null}
                  onClick={() =>
                    run("pay", async () => {
                      await portalFetch("pay-now", { customerId, subscriptionId: sub.id });
                      setPaying(true);
                    })
                  }
                >
                  {busy === "pay" ? "Checking…" : "Pay now"}
                </Button>
              )}
              <Button
                size="sm"
                variant={mustSign(sub.problem ?? "") ? "default" : "outline"}
                disabled={busy !== null}
                onClick={() => run("fix", () => toCheckout())}
              >
                {busy === "fix" ? "Opening…" : "Fix payment"}
              </Button>
            </div>
          )}
        </Notice>
      )}
      {status === "paused" && (
        <Notice>
          {sub.pausedBy === "merchant"
            ? `${shop} paused this subscription. Nothing is charged until they resume it.`
            : "Nothing is charged while it is paused."}
        </Notice>
      )}

      <div className="flex flex-wrap gap-2 empty:hidden">
        {canChange && button("Change plan", "plan")}
        {canChange && button("Change wallet", "wallet")}
        {settled &&
          !cancelOnly &&
          sub.canAddBackup &&
          (status === "active" || status === "past_due") &&
          button("Add backup wallet", "backup")}
        {mayEndLater && !cancelOnly && button("Pause", "pause")}
        {settled &&
          !cancelOnly &&
          status === "paused" &&
          sub.pausedBy !== "merchant" &&
          button("Resume", "resume")}
        {settled && !cancelOnly && status === "active" && sub.cancelAtPeriodEnd && sub.mayKeep && (
          <Button
            variant="outline"
            size="sm"
            disabled={busy !== null}
            onClick={() =>
              run("keep", () => post("resume-schedule", "Your subscription goes on."))
            }
          >
            {busy === "keep" ? "Working…" : "Keep subscription"}
          </Button>
        )}
        {mayEndLater && button("Cancel", "end", "ghost")}
        {!sub.beingCancelled &&
          (["past_due", "paused"].includes(status) ||
            (status === "active" && (sub.isGift || sub.cancelAtPeriodEnd))) &&
          button("Cancel now", "now", "ghost")}
        {settled &&
          (isTrial || status === "trial_conversion_failed") &&
          button(isTrial && !sub.isChange ? "Cancel trial" : "Cancel", "trial", "ghost")}
        {!cancelOnly && ["cancelled", "expired"].includes(status) && sub.checkoutId && (
          <Button variant="outline" size="sm" asChild>
            <a href={`/checkout/restart/${sub.checkoutId}`}>Subscribe again</a>
          </Button>
        )}
      </div>

      <ConfirmDialog
        open={open === "end"}
        onOpenChange={close}
        title={`Cancel ${sub.productName}?`}
        description={`It stays active until ${sub.nextChargeDate ? formatDate(sub.nextChargeDate) : "the end of the period"}, which you have paid for. After that nothing is charged.`}
        confirmLabel="Cancel at the end of the period"
        cancelLabel="Keep it"
        variant="destructive"
        onConfirm={() => post("cancel-at-period-end", "Your subscription will not renew.")}
      />
      <ConfirmDialog
        open={open === "now"}
        onOpenChange={close}
        title={`Cancel ${sub.productName} now?`}
        description="It ends at once and nothing more is charged. This cannot be undone."
        confirmLabel="Cancel now"
        cancelLabel="Keep it"
        variant="destructive"
        onConfirm={() => post("cancel-subscription", "Your subscription is cancelled.")}
      />
      <ConfirmDialog
        open={open === "trial"}
        onOpenChange={close}
        title={`Cancel ${sub.productName}?`}
        description={
          sub.isChange && sub.trialEndsAt
            ? `It ends at once and nothing is charged. You also lose the time you still have, until ${formatDate(sub.trialEndsAt)}.`
            : "It ends at once and nothing is charged."
        }
        confirmLabel="Cancel now"
        cancelLabel="Keep it"
        variant="destructive"
        onConfirm={() => post("cancel-trial", "Cancelled. Nothing was charged.")}
      />
      <ConfirmDialog
        open={open === "pause"}
        onOpenChange={close}
        title={`Pause ${sub.productName}?`}
        description="Nothing is charged until you resume it. The days you have paid for are kept."
        confirmLabel="Pause"
        cancelLabel="Not now"
        onConfirm={() => post("pause-subscription", "Your subscription is paused.")}
      />
      <ConfirmDialog
        open={open === "resume"}
        onOpenChange={close}
        title={`Resume ${sub.productName}?`}
        description="The next payment moves by the time it was paused."
        confirmLabel="Resume"
        cancelLabel="Not now"
        onConfirm={() => post("resume-subscription", "Your subscription is running again.")}
      />
      <ConfirmDialog
        open={open === "wallet"}
        onOpenChange={close}
        title="Pay from another wallet"
        description={`You sign the same plan with the new wallet on the next page. Nothing is charged before ${nextCharge ? formatDate(nextCharge) : "the next payment"}, and the old wallet is not used any more. You pay what the shop asks for this plan today: you see the price before you sign.`}
        confirmLabel="Continue"
        cancelLabel="Not now"
        onConfirm={() => toCheckout()}
      />
      {open === "plan" && (
        <ChangePlanDialog
          sub={sub}
          customerId={customerId}
          onClose={close}
          onChoose={toCheckout}
        />
      )}
      {open === "backup" && (
        <BackupWallet
          subscriptionId={sub.id}
          customerId={customerId}
          price={sub.price ?? "one payment"}
          onClose={close}
          onAdded={() => {
            close();
            toast.success("The backup wallet was added.");
            onChanged();
          }}
        />
      )}
    </li>
  );
}

function factLabel(sub: PortalSubscription): string {
  if (sub.status === "trialing") return sub.isChange ? "Starts and first charged" : "Free until";
  return sub.cancelAtPeriodEnd ? "Active until" : "Next charge";
}

function Fact({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div>
      <dt className="text-xs text-foreground-muted">{label}</dt>
      <dd className="mt-0.5">{children}</dd>
    </div>
  );
}

function Notice({
  title,
  tone,
  children,
}: {
  title?: string;
  tone?: "warning";
  children: ReactNode;
}) {
  return (
    <div
      className={`rounded-lg border p-4 text-sm text-foreground-muted ${
        tone === "warning" ? "border-warning-border bg-warning-muted" : "border-border bg-surface-2"
      }`}
    >
      {title && <p className="mb-1 font-medium text-foreground">{title}</p>}
      {children}
    </div>
  );
}
