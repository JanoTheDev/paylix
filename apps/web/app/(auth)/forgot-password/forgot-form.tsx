"use client";

import { type FormEvent, type ReactNode, useState } from "react";
import { AuthCard } from "@/components/auth-card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { authClient } from "@/lib/auth-client";
import { errorMessage } from "@/lib/error-message";

export function ForgotForm({ footer }: { footer: ReactNode }) {
  const [email, setEmail] = useState("");
  const [sent, setSent] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  async function submit(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError("");
    try {
      const { error: failed } = await authClient.requestPasswordReset({ email });
      if (failed) setError(errorMessage(failed, "Could not send the link. Please try again."));
      else setSent(true);
    } catch (err) {
      setError(errorMessage(err, "Could not send the link. Please try again."));
    }
    setBusy(false);
  }

  if (sent) {
    return (
      <AuthCard
        title="Check your mail"
        // Never says whether there is an account.
        description={`If there is an account for ${email}, a link to choose a new password is on its way. It works for one hour.`}
        footer={footer}
      />
    );
  }
  return (
    <AuthCard
      title="Forgot your password?"
      description="We will mail you a link to choose a new one."
      error={error}
      footer={footer}
    >
      <form onSubmit={submit} className="flex flex-col gap-4">
        <div className="flex flex-col gap-2">
          <Label htmlFor="email">Email</Label>
          <Input
            id="email"
            type="email"
            autoComplete="email"
            placeholder="you@example.com"
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            required
          />
        </div>
        <Button type="submit" className="w-full" disabled={busy}>
          {busy ? "Sending…" : "Send link"}
        </Button>
      </form>
    </AuthCard>
  );
}
