"use client";

import { getToken, type NetworkKey } from "@paylix/config/networks";
import { useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Skeleton } from "@/components/ui/skeleton";
import { formatInterval } from "@/lib/billing-intervals";
import { errorMessage } from "@/lib/error-message";
import { formatAmount, formatDate } from "@/lib/format";
import type { PortalSubscription } from "./load-portal";
import { portalFetch } from "./portal-api";

interface Plan {
  id: string;
  name: string;
  description: string | null;
  billingInterval: string | null;
  amount: string;
  networkKey: string;
  tokenSymbol: string;
}

function priceOf(plan: Plan): string {
  const { decimals } = getToken(plan.networkKey as NetworkKey, plan.tokenSymbol);
  const price = formatAmount(plan.amount, { decimals, symbol: plan.tokenSymbol });
  return `${price} ${formatInterval(plan.billingInterval)}`;
}

export function ChangePlanDialog({
  sub,
  customerId,
  onClose,
  onChoose,
}: {
  sub: PortalSubscription;
  customerId: string;
  onClose: () => void;
  onChoose: (productId: string) => Promise<void>;
}) {
  const [plans, setPlans] = useState<Plan[] | null>(null);
  const [chosen, setChosen] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const startsAt = sub.status === "trialing" ? sub.trialEndsAt : sub.nextChargeDate;

  useEffect(() => {
    const query = new URLSearchParams({ customerId, subscriptionId: sub.id });
    portalFetch<{ plans: Plan[] }>(`change-subscription?${query}`).then(
      (answer) => setPlans(answer.plans),
      (err) => setError(errorMessage(err, "The plans could not be loaded.")),
    );
  }, [customerId, sub.id]);

  async function choose() {
    setBusy(true);
    setError(null);
    try {
      await onChoose(chosen);
    } catch (err) {
      setError(errorMessage(err, "That did not work. Please try again."));
      setBusy(false);
    }
  }

  return (
    <Dialog open onOpenChange={() => !busy && onClose()}>
      <DialogContent className="border-border bg-surface-1 sm:max-w-[440px]">
        <DialogHeader>
          <DialogTitle>Change plan</DialogTitle>
          <DialogDescription>
            {startsAt
              ? `Nothing is charged today. The new plan starts on ${formatDate(startsAt)}, when your current period ends.`
              : "The new plan starts when your current period ends."}
          </DialogDescription>
        </DialogHeader>
        {!plans && !error && (
          <div role="status" aria-label="Loading plans" className="flex flex-col gap-2">
            <Skeleton className="h-14 w-full" />
            <Skeleton className="h-14 w-full" />
          </div>
        )}
        {plans?.length === 0 && (
          <p className="text-sm text-foreground-muted">This shop has no other plan in your coin.</p>
        )}
        {plans && plans.length > 0 && (
          <fieldset className="flex max-h-[50vh] flex-col gap-2 overflow-y-auto">
            <legend className="sr-only">Plans</legend>
            {plans.map((plan) => (
              <label
                key={plan.id}
                className="flex cursor-pointer items-start gap-3 rounded-lg border border-border p-3 text-sm has-[:checked]:border-primary has-[:focus-visible]:ring-2 has-[:focus-visible]:ring-ring"
              >
                <input
                  type="radio"
                  name="plan"
                  value={plan.id}
                  checked={chosen === plan.id}
                  onChange={() => setChosen(plan.id)}
                  className="mt-1 accent-primary"
                />
                <span className="min-w-0">
                  <span className="block font-medium">{plan.name}</span>
                  <span className="block text-foreground-muted">{priceOf(plan)}</span>
                </span>
              </label>
            ))}
          </fieldset>
        )}
        {error && (
          <p role="alert" className="text-sm text-destructive">
            {error}
          </p>
        )}
        <DialogFooter>
          <Button variant="ghost" onClick={onClose} disabled={busy}>
            Not now
          </Button>
          <Button onClick={choose} disabled={!chosen || busy}>
            {busy ? "Opening…" : "Continue"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
