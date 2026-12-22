"use client";

import { type FormEvent, useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { errorMessage } from "@/lib/error-message";

function helpText(sent: boolean, isKnown: boolean): string {
  if (sent) {
    return isKnown
      ? "If the shop has an email address for you, a new link is on its way. It works for 24 hours."
      : "If you have a subscription with this address, a link is on its way. It works for 24 hours.";
  }
  return isKnown
    ? "For your safety a link works only for a while. We can send a new one to the email address the shop has for you."
    : "Enter the email address of your subscription. We send you a link to sign in.";
}

/** Mails a sign-in link: to the customer of an old link, or to a typed address. */
export function SignIn({ customerId, canMail }: { customerId?: string; canMail: boolean }) {
  const [email, setEmail] = useState("");
  const [state, setState] = useState<"idle" | "busy" | "sent">("idle");
  const [error, setError] = useState<string | null>(null);

  async function send(event: FormEvent) {
    event.preventDefault();
    setState("busy");
    setError(null);
    try {
      const response = await fetch("/api/portal/link", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(customerId ? { customerId } : { email }),
      });
      if (!response.ok) {
        throw new Error(errorMessage(await response.json().catch(() => null), "No link was sent."));
      }
      setState("sent");
    } catch (err) {
      setError(errorMessage(err, "No link was sent. Please try again."));
      setState("idle");
    }
  }

  return (
    <main className="mx-auto w-full max-w-[480px] px-4 py-12">
      <div className="rounded-xl border border-border bg-surface-1 p-8 text-center">
        <h1 className="mb-2 text-xl font-semibold tracking-tight">
          {state === "sent"
            ? "Check your email"
            : customerId
              ? "Your link has expired"
              : "See your subscriptions"}
        </h1>
        <p role="status" className="text-sm leading-relaxed text-foreground-muted">
          {canMail
            ? helpText(state === "sent", customerId !== undefined)
            : "This site cannot send mails. Please ask the shop for a new link."}
        </p>
        {canMail && state !== "sent" && (
          <form onSubmit={send} className="mt-6 flex flex-col gap-3 text-left">
            {!customerId && (
              <div className="flex flex-col gap-2">
                <Label htmlFor="email">Email</Label>
                <Input
                  id="email"
                  type="email"
                  autoComplete="email"
                  required
                  value={email}
                  onChange={(event) => setEmail(event.target.value)}
                />
              </div>
            )}
            <Button type="submit" size="xl" disabled={state === "busy"}>
              {state === "busy" ? "Sending…" : customerId ? "Email me a new link" : "Email me a link"}
            </Button>
            {error && (
              <p role="alert" className="text-center text-sm text-destructive">
                {error}
              </p>
            )}
          </form>
        )}
      </div>
    </main>
  );
}
