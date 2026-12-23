"use client";

import dynamic from "next/dynamic";
import { useCallback, useEffect, useRef, useState } from "react";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { loadAgain } from "@/lib/load-again";
import { BuyerForm, useBuyerDetails } from "./buyer-details";
import { type Answer, createCheckoutApi, stateIn } from "./checkout-api";
import { CompletedCard, ExpiredCard } from "./end-states";
import { hideLinkKey } from "./link-key";
import { OrderSummary } from "./order-summary";
import { CouponBox, CurrencyPicker } from "./pay-options";
import type { Checkout, CheckoutStatus } from "./types";

const LoadingWallets = () => (
  <Button size="xl" disabled>
    Loading wallets…
  </Button>
);
const WalletPay = dynamic(() => loadAgain(() => import("./wallet-pay")), {
  ssr: false,
  loading: LoadingWallets,
});

const isOpen = (status: CheckoutStatus) =>
  !["relaying", "completed", "expired"].includes(status);

/** Puts what an answer says about the order into the checkout on the screen. */
function withAnswer(checkout: Checkout, body: Record<string, unknown>): Checkout {
  const state = { ...checkout.state, ...stateIn(body) };
  const token =
    state.tokenSymbol === checkout.token?.symbol
      ? checkout.token
      : (checkout.prices.find((p) => p.token.symbol === state.tokenSymbol)?.token ?? null);
  const kept = <K extends "coupon" | "bill" | "subscription">(key: K) =>
    key in body ? (body[key] as Checkout[K]) : checkout[key];
  return {
    ...checkout,
    state,
    token,
    // The answer to a code names its length; the checkout itself holds it as `coupon`.
    coupon:
      typeof body.duration === "string"
        ? {
            duration: body.duration,
            durationInCycles: (body.durationInCycles as number | null) ?? null,
          }
        : kept("coupon"),
    bill: kept("bill"),
    subscription: kept("subscription"),
  };
}

export function CheckoutClient({
  checkout: initial,
  checkoutKey,
}: {
  checkout: Checkout;
  /** From the buyer's link. Without it the order can be paid but not changed. */
  checkoutKey: string | null;
}) {
  const [api] = useState(() => createCheckoutApi(initial.id, checkoutKey));
  const [checkout, setCheckout] = useState(initial);
  const latest = useRef(initial);
  // Counts what changed the checkout, so a slow answer cannot undo a newer one.
  const version = useRef(0);

  const [editable, setEditable] = useState(true);
  const [paying, setPaying] = useState(false);
  /** How many changes of the coin or the coupon are under way. */
  const [changing, setChanging] = useState(0);
  const [keyHidden, setKeyHidden] = useState(false);
  const [seen, setSeen] = useState(false);
  const [failed, setFailed] = useState(false);
  const [redirecting, setRedirecting] = useState(false);
  const [portalUrl, setPortalUrl] = useState<string | null>(null);
  const [trialRefused, setTrialRefused] = useState<string | null>(null);

  const { status } = checkout.state;
  const open = isOpen(status);

  const change = useCallback((next: Checkout) => {
    version.current++;
    latest.current = next;
    setCheckout(next);
  }, []);

  /** Shows the paid order, and goes back to the shop when it was paid just now. */
  const complete = useCallback((body: Record<string, unknown>, justNow: boolean) => {
    if (body.customerUuid && body.portalToken) {
      setPortalUrl(`/portal/${body.customerUuid}?token=${body.portalToken}`);
    }
    if (justNow && latest.current.successUrl) setRedirecting(true);
  }, []);

  const refresh = useCallback(async (): Promise<Checkout> => {
    const mine = ++version.current;
    const { ok, body } = await api.request("", "GET");
    if (!ok || mine !== version.current) return latest.current;

    const before = latest.current.state.status;
    // The answer that reports a failed payment was read before it was undone.
    if (body.reverted) body.status = "viewed";
    const next = withAnswer(latest.current, body);
    change(next);
    if (before === "relaying" && isOpen(next.state.status)) {
      setFailed(true);
      setSeen(false);
    }
    if (body.seen) setSeen(true);
    if (next.state.status === "completed") complete(body, before !== "completed");
    return next;
  }, [api, change, complete]);

  const onSaved = useCallback(
    (answer: Answer) => change(withAnswer(latest.current, answer.body)),
    [change],
  );
  const details = useBuyerDetails({
    api,
    fields: initial.fields,
    initial: initial.buyer,
    onSaved,
  });

  // Before any wallet code runs, and after Next has taken over the address: it
  // would put back the one it started with.
  useEffect(() => {
    const timer = setTimeout(() => {
      hideLinkKey(checkoutKey);
      setKeyHidden(true);
    }, 0);
    return () => clearTimeout(timer);
  }, [checkoutKey]);

  // Says that the buyer is here, which also opens the checkout for changes.
  useEffect(() => {
    const arrive = async () => {
      if (!isOpen(latest.current.state.status)) return refresh();
      const mine = version.current;
      const answer = await api.request("", "PATCH", { status: "viewed" });
      if (answer.code === "checkout_token_required") return setEditable(false);
      if (!answer.ok) return refresh();
      if (mine === version.current) change(withAnswer(latest.current, answer.body));
    };
    arrive().catch(() => {});
  }, [api, change, refresh]);

  // A payment on its way: every second for a minute, then every five, without end.
  const [slow, setSlow] = useState(false);
  useEffect(() => {
    if (status !== "relaying") return;
    const since = Date.now();
    let timer: ReturnType<typeof setTimeout>;
    const next = () => {
      const waited = Date.now() - since;
      setSlow(waited > 90_000);
      timer = setTimeout(() => refresh().then(next, next), waited < 60_000 ? 1_000 : 5_000);
    };
    next();
    return () => clearTimeout(timer);
  }, [status, refresh]);

  // Coming back to the tab shows at once what happened in the meantime.
  useEffect(() => {
    const look = () => {
      const now = latest.current.state.status;
      if (document.visibilityState !== "visible") return;
      if (now !== "completed" && now !== "expired") refresh().catch(() => {});
    };
    document.addEventListener("visibilitychange", look);
    return () => document.removeEventListener("visibilitychange", look);
  }, [refresh]);

  const { expiresAt } = checkout.state;
  useEffect(() => {
    if (!open) return;
    let timer: ReturnType<typeof setTimeout>;
    const wait = () => {
      const left = Date.parse(expiresAt) - api.now().getTime();
      // Longer timers than 2^31 ms fire at once.
      const delay = Math.min(Math.max(left + 500, 5_000), 2 ** 31 - 1);
      timer = setTimeout(() => {
        if (Date.parse(expiresAt) > api.now().getTime()) return wait();
        refresh().then(wait, wait);
      }, delay);
    };
    wait();
    return () => clearTimeout(timer);
  }, [open, expiresAt, api, refresh]);

  const { successUrl } = checkout;
  useEffect(() => {
    if (!redirecting || !successUrl) return;
    const timer = setTimeout(() => window.location.assign(successUrl), 1_500);
    return () => clearTimeout(timer);
  }, [redirecting, successUrl]);

  // Lets the shop remind buyers who left without paying.
  useEffect(() => {
    if (!open || paying || !editable) return;
    const leave = () =>
      navigator.sendBeacon(
        `/api/checkout/${initial.id}`,
        new Blob([JSON.stringify({ status: "abandoned" })], { type: "application/json" }),
      );
    window.addEventListener("beforeunload", leave);
    return () => window.removeEventListener("beforeunload", leave);
  }, [open, paying, editable, initial.id]);

  const { token, network, product } = checkout;
  const offline = useProcessingOffline(network?.key ?? null, open && !paying);
  // What is being paid already is no free trial.
  const trial = open && product.trialSeconds > 0 && trialRefused === null;

  if (status === "completed") {
    return (
      <CompletedCard checkout={checkout} portalUrl={portalUrl} redirecting={redirecting} />
    );
  }
  if (status === "expired") return <ExpiredCard checkout={checkout} />;

  const needs = {
    country: checkout.fields.includes("country") && !/^[A-Z]{2}$/.test(details.values.country),
    email: trial && !details.values.email.includes("@"),
  };
  let blocked: string | null = null;
  if (needs.country) blocked = "Fill in your country (two letters) to go on.";
  else if (needs.email) blocked = "Fill in your email address to start the free trial.";
  // Without the key from the link nothing can be filled in or chosen.
  const linkIncomplete =
    !editable && (blocked !== null || !token || checkout.change !== null);
  if (changing > 0) blocked = "Your order is being updated.";

  const optionProps = {
    checkout,
    api,
    disabled: paying,
    onChanged: async (answer: Answer) => {
      change(withAnswer(latest.current, answer.body));
      // Another coin can come with another payout wallet and fee ceiling.
      return refresh();
    },
    onBusy: (busy: boolean) => setChanging((n) => n + (busy ? 1 : -1)),
  };

  return (
    <Card className="w-full max-w-[720px] gap-0 overflow-hidden py-0 shadow-floating">
      <div className="grid grid-cols-1 lg:grid-cols-2">
        <OrderSummary checkout={checkout} trialOffered={trial} />

        <div className="flex flex-col gap-4 border-t border-border p-6 sm:p-8 lg:border-t-0">
          {!open ? (
            <OnItsWay checkout={checkout} seen={seen} slow={slow} />
          ) : linkIncomplete ? (
            <Alert className="border-warning-border bg-warning-muted">
              <AlertTitle className="text-warning">This link is not complete</AlertTitle>
              <AlertDescription className="text-xs">
                Open the checkout again from the shop, or copy the whole link you were given.
              </AlertDescription>
            </Alert>
          ) : (
            <>
              {failed && (
                <Alert variant="destructive">
                  <AlertDescription className="text-xs">
                    The payment did not go through on the network. Nothing was charged. Please try
                    again.
                  </AlertDescription>
                </Alert>
              )}
              {editable && (
                <>
                  <CurrencyPicker {...optionProps} />
                  <BuyerForm
                    fields={checkout.fields}
                    required={[...(trial ? (["email"] as const) : []), "country"]}
                    details={details}
                    disabled={paying}
                  />
                  {checkout.takesCoupon && <CouponBox {...optionProps} />}
                </>
              )}
              {trialRefused && (
                <p role="status" className="text-xs text-warning">
                  {trialRefused}
                </p>
              )}
              {offline && (
                <Alert className="border-warning-border bg-warning-muted">
                  <AlertTitle className="text-warning">Payments are paused</AlertTitle>
                  <AlertDescription className="text-xs">
                    Payments are not being processed right now. Please try again in a few minutes.
                  </AlertDescription>
                </Alert>
              )}
              {token && network && !offline && !keyHidden && <LoadingWallets />}
              {token && network && !offline && keyHidden && (
                <WalletPay
                  checkout={{ ...checkout, token, network }}
                  api={api}
                  trial={trial}
                  savedEmail={details.savedEmail}
                  blocked={blocked}
                  prepare={async () => {
                    setFailed(false);
                    return (await details.save()) ? refresh() : null;
                  }}
                  refresh={refresh}
                  requote={async () => {
                    const { ok } = await api.request("/pick-currency", "POST", {
                      networkKey: network.key,
                      tokenSymbol: token.symbol,
                    });
                    await refresh();
                    return ok;
                  }}
                  onBusy={setPaying}
                  onRelayed={(txHash) => {
                    const { state } = latest.current;
                    change({ ...latest.current, txHash, state: { ...state, status: "relaying" } });
                  }}
                  onTrialStarted={(body) => {
                    const { state } = latest.current;
                    change({
                      ...latest.current,
                      subscription: { status: "trialing", trialEndsAt: String(body.trialEndsAt) },
                      state: { ...state, status: "completed" },
                    });
                    complete(body, true);
                  }}
                  onTrialRefused={setTrialRefused}
                />
              )}
            </>
          )}
        </div>
      </div>
      <p className="border-t border-border py-3 text-center text-[11px] text-muted-foreground">
        {network ? `Payments on ${network.name}. ` : ""}Powered by Paylix
      </p>
    </Card>
  );
}

function OnItsWay({
  checkout,
  seen,
  slow,
}: {
  checkout: Checkout;
  seen: boolean;
  slow: boolean;
}) {
  const { network, txHash } = checkout;
  return (
    <div className="flex flex-1 flex-col items-center justify-center gap-3 py-6 text-center">
      <span aria-hidden className="relative flex h-3 w-3">
        <span className="absolute inline-flex h-full w-full rounded-full bg-primary opacity-75 motion-safe:animate-ping" />
        <span className="relative inline-flex h-3 w-3 rounded-full bg-primary" />
      </span>
      <div role="status" className="space-y-2">
        <p className="font-medium">{seen ? "Payment seen, finalising" : "Payment sent"}</p>
        <p className="text-sm leading-relaxed text-muted-foreground">
          {slow
            ? "This takes longer than usual. There is nothing you need to do, and you will not be charged twice."
            : seen
              ? "The network has your payment. The last check takes a few seconds."
              : "Waiting for the network to pick it up."}
        </p>
        <p className="text-xs text-muted-foreground">
          You can close this page. The payment goes on without it.
        </p>
      </div>
      {txHash && network && (
        <a
          href={`${network.explorer}/tx/${txHash}`}
          target="_blank"
          rel="noopener noreferrer"
          className="text-xs text-muted-foreground underline underline-offset-4 hover:text-foreground"
        >
          View the transaction
        </a>
      )}
    </div>
  );
}

/** True only when nobody reads this network's payments, not while it catches up. */
function useProcessingOffline(networkKey: string | null, enabled: boolean): boolean {
  const [offline, setOffline] = useState(false);
  useEffect(() => {
    if (!networkKey || !enabled) return;
    let gone = false;
    const look = async () => {
      const res = await fetch(`/api/system/indexer-status?network=${networkKey}`, {
        cache: "no-store",
      });
      if (!res.ok) return;
      const { status } = (await res.json()) as { status?: string };
      if (!gone) setOffline(status === "offline");
    };
    const run = () => void look().catch(() => {});
    run();
    const timer = setInterval(run, 30_000);
    return () => {
      gone = true;
      clearInterval(timer);
    };
  }, [networkKey, enabled]);
  return offline;
}
