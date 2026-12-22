"use client";

import Link from "next/link";
import { type FormEvent, useState } from "react";
import { AuthCard, authLinkClass } from "@/components/auth-card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { authClient } from "@/lib/auth-client";
import { errorMessage } from "@/lib/error-message";

export function ResetForm({ token }: { token: string }) {
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState(false);
  const [error, setError] = useState("");

  async function submit(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError("");
    try {
      const { error: failed } = await authClient.resetPassword({ newPassword: password, token });
      if (!failed) setDone(true);
      else if (failed.code === "INVALID_TOKEN") {
        setError("This link was used already or is too old. Ask for a new one.");
      } else setError(errorMessage(failed, "Could not save the password. Please try again."));
    } catch (err) {
      setError(errorMessage(err, "Could not save the password. Please try again."));
    }
    setBusy(false);
  }

  if (done) {
    return (
      <AuthCard
        title="Your password is changed"
        description="You are signed out on every device. Sign in with your new password."
      >
        <Button asChild className="w-full">
          <Link href="/login">Sign in</Link>
        </Button>
      </AuthCard>
    );
  }
  return (
    <AuthCard
      title="Choose a new password"
      description="At least 8 characters. You will be signed out on every device."
      error={error}
      footer={
        <Link href="/forgot-password" className={authLinkClass}>
          Ask for a new link
        </Link>
      }
    >
      <form onSubmit={submit} className="flex flex-col gap-4">
        <div className="flex flex-col gap-2">
          <Label htmlFor="password">New password</Label>
          <Input
            id="password"
            type="password"
            autoComplete="new-password"
            minLength={8}
            maxLength={128}
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            required
          />
        </div>
        <Button type="submit" className="w-full" disabled={busy}>
          {busy ? "Saving…" : "Save password"}
        </Button>
      </form>
    </AuthCard>
  );
}
