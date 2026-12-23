"use client";

import { useState } from "react";
import { MonoText } from "@/components/mono-text";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { errorMessage } from "@/lib/error-message";
import { formatAmount } from "@/lib/format";
import type { Answer, CheckoutApi } from "./checkout-api";
import type { Checkout } from "./types";

/** Runs one change of the checkout at a time and keeps its error for the screen. */
function useChange({ onChanged, onBusy }: Pick<OptionProps, "onChanged" | "onBusy">) {
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  async function run(name: string, send: () => Promise<Answer>, fallback: string) {
    setBusy(name);
    onBusy(true);
    setError(null);
    try {
      const answer = await send();
      if (!answer.ok) {
        setError(errorMessage(answer.body, fallback));
        return false;
      }
      await onChanged(answer);
      return true;
    } catch (err) {
      setError(errorMessage(err, fallback));
      return false;
    } finally {
      setBusy(null);
      onBusy(false);
    }
  }
  return { busy, error, run };
}

interface OptionProps {
  checkout: Checkout;
  api: CheckoutApi;
  disabled: boolean;
  onChanged: (answer: Answer) => Promise<unknown>;
  /** The order is not what the page shows until this ends. */
  onBusy: (busy: boolean) => void;
}

export function CurrencyPicker({ checkout, api, disabled, ...change }: OptionProps) {
  const { busy, error, run } = useChange(change);
  const { prices, network, state } = checkout;
  if (prices.length === 0 && !state.tokenSymbol) {
    return (
      <p role="alert" className="text-sm text-destructive">
        This product can&apos;t be bought right now. Nothing was charged. Please contact the shop.
      </p>
    );
  }
  if (!network || (prices.length < 2 && state.tokenSymbol)) return null;

  return (
    <fieldset>
      <legend className="mb-2 text-sm font-medium">Pay with a coin on {network.name}</legend>
      <div className="flex flex-col gap-2">
        {prices.map(({ token, amount }) => {
          const selected = token.symbol === state.tokenSymbol;
          return (
            <button
              key={token.symbol}
              type="button"
              aria-pressed={selected}
              disabled={disabled || busy !== null}
              onClick={() =>
                !selected &&
                run(
                  token.symbol,
                  () =>
                    api.request("/pick-currency", "POST", {
                      networkKey: network.key,
                      tokenSymbol: token.symbol,
                    }),
                  "This coin could not be chosen. Please try again.",
                )
              }
              className={`flex items-center justify-between gap-3 rounded-lg border px-4 py-3 text-left text-sm transition-colors outline-none focus-visible:ring-[3px] focus-visible:ring-primary/30 disabled:cursor-not-allowed disabled:opacity-60 ${
                selected
                  ? "border-primary/50 bg-primary/5"
                  : "border-border bg-background hover:border-primary/40 hover:bg-primary/5"
              }`}
            >
              <span className="flex flex-col">
                <span className="font-medium">{token.symbol}</span>
                <span className="text-xs text-muted-foreground">
                  {busy === token.symbol ? "Choosing…" : token.name}
                </span>
              </span>
              <MonoText className="font-medium">{formatAmount(amount, token)}</MonoText>
            </button>
          );
        })}
      </div>
      {error && (
        <p role="alert" className="mt-2 text-xs text-destructive">
          {error}
        </p>
      )}
    </fieldset>
  );
}

export function CouponBox({ checkout, api, disabled, ...change }: OptionProps) {
  const [code, setCode] = useState("");
  const { busy, error, run } = useChange(change);
  const { token, state } = checkout;
  if (!token) return null;

  return (
    <div className="rounded-md border border-border bg-background p-3 text-sm">
      {state.discountAmount !== null ? (
        <div className="flex items-center justify-between gap-3">
          <p>
            <span className="font-medium">Coupon applied</span>{" "}
            <MonoText className="text-muted-foreground">
              {formatAmount(state.discountAmount, token)} off
            </MonoText>
          </p>
          <Button
            variant="ghost"
            size="sm"
            disabled={disabled || busy !== null}
            onClick={() =>
              run(
                "remove",
                () => api.request("/apply-coupon", "DELETE"),
                "The coupon could not be removed.",
              )
            }
          >
            Remove
          </Button>
        </div>
      ) : (
        <form
          className="flex flex-col gap-2"
          onSubmit={async (e) => {
            e.preventDefault();
            const applied = await run(
              "apply",
              () => api.request("/apply-coupon", "POST", { code: code.trim() }),
              "This code could not be used.",
            );
            if (applied) setCode("");
          }}
        >
          <Label htmlFor="coupon">Discount code</Label>
          <div className="flex gap-2">
            <Input
              id="coupon"
              value={code}
              onChange={(e) => setCode(e.target.value)}
              autoComplete="off"
              disabled={disabled}
            />
            <Button
              type="submit"
              variant="outline"
              disabled={disabled || busy !== null || code.trim().length < 2}
            >
              {busy ? "Applying…" : "Apply"}
            </Button>
          </div>
        </form>
      )}
      {error && (
        <p role="alert" className="mt-2 text-xs text-destructive">
          {error}
        </p>
      )}
    </div>
  );
}
