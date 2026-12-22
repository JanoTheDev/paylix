"use client";

import { zodResolver } from "@hookform/resolvers/zod";
import Link from "next/link";
import { type FormEvent, useState } from "react";
import { useForm } from "react-hook-form";
import * as z from "zod";
import { AuthCard, authLinkClass } from "@/components/auth-card";
import { Button } from "@/components/ui/button";
import {
  Form,
  FormControl,
  FormField,
  FormItem,
  FormLabel,
  FormMessage,
} from "@/components/ui/form";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { signIn, twoFactor } from "@/lib/auth-client";
import { errorMessage } from "@/lib/error-message";

const schema = z.object({
  email: z.string().email("Invalid email"),
  password: z.string().min(1, "Password is required"),
});

type FormValues = z.infer<typeof schema>;

export function LoginForm({
  target,
  email,
  query,
  canSignUp,
}: {
  target: string;
  email: string;
  query: string;
  canSignUp: boolean;
}) {
  const [error, setError] = useState("");
  const [askCode, setAskCode] = useState(false);
  const form = useForm<FormValues>({
    resolver: zodResolver(schema),
    defaultValues: { email, password: "" },
  });

  async function onSubmit(values: FormValues) {
    setError("");
    try {
      const result = await signIn.email(values);
      if (result.error) {
        setError(errorMessage(result.error, "Invalid email or password"));
      } else if (result.data?.twoFactorRedirect) {
        setAskCode(true);
      } else {
        // A full load, so nothing of an earlier account is left on the page.
        window.location.assign(target);
      }
    } catch (err) {
      setError(errorMessage(err, "Something went wrong. Please try again."));
    }
  }

  if (askCode) {
    return (
      <CodeStep
        target={target}
        onExpired={() => {
          setAskCode(false);
          setError("That took too long. Please sign in again.");
        }}
      />
    );
  }

  return (
    <AuthCard
      title="Sign in"
      description="Welcome back to Paylix"
      error={error}
      footer={
        canSignUp && (
          <>
            Don&apos;t have an account?{" "}
            <Link href={`/register${query}`} className={authLinkClass}>
              Sign up
            </Link>
          </>
        )
      }
    >
      <Form {...form}>
        <form
          onSubmit={form.handleSubmit(onSubmit)}
          // Without JavaScript a password must never end up in the address.
          method="post"
          className="flex flex-col gap-4"
        >
          <FormField
            control={form.control}
            name="email"
            render={({ field }) => (
              <FormItem>
                <FormLabel>Email</FormLabel>
                <FormControl>
                  <Input type="email" placeholder="you@example.com" autoComplete="email" {...field} />
                </FormControl>
                <FormMessage />
              </FormItem>
            )}
          />
          <FormField
            control={form.control}
            name="password"
            render={({ field }) => (
              <FormItem>
                <FormLabel>Password</FormLabel>
                <FormControl>
                  <Input
                    type="password"
                    placeholder="••••••••"
                    autoComplete="current-password"
                    {...field}
                  />
                </FormControl>
                <FormMessage />
              </FormItem>
            )}
          />
          <Button type="submit" className="w-full" disabled={form.formState.isSubmitting}>
            {form.formState.isSubmitting ? "Signing in…" : "Sign in"}
          </Button>
          <Link href="/forgot-password" className="text-center text-sm text-foreground-muted hover:text-foreground">
            Forgot your password?
          </Link>
        </form>
      </Form>
    </AuthCard>
  );
}

function CodeStep({ target, onExpired }: { target: string; onExpired: () => void }) {
  const [backup, setBackup] = useState(false);
  const [code, setCode] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  async function submit(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError("");
    try {
      const verify = backup ? twoFactor.verifyBackupCode : twoFactor.verifyTotp;
      const { error: failed } = await verify({ code: code.replace(/\s/g, "") });
      if (!failed) {
        window.location.assign(target);
        return;
      }
      if (/INVALID_TWO_FACTOR_COOKIE|TOO_MANY_ATTEMPTS/.test(failed.code ?? "")) onExpired();
      else setError(errorMessage(failed, "This code is not correct."));
    } catch (err) {
      setError(errorMessage(err, "Something went wrong. Please try again."));
    }
    setBusy(false);
  }

  return (
    <AuthCard
      title="Two-step login"
      description={
        backup
          ? "Enter one of the backup codes you saved. Each works once."
          : "Enter the 6-digit code from your authenticator app."
      }
      error={error}
    >
      <form onSubmit={submit} className="flex flex-col gap-4">
        <div className="flex flex-col gap-2">
          <Label htmlFor="code">{backup ? "Backup code" : "Code"}</Label>
          <Input
            // Another field, so the keyboard and the focus change with it.
            key={String(backup)}
            id="code"
            value={code}
            onChange={(e) => setCode(e.target.value)}
            inputMode={backup ? "text" : "numeric"}
            autoComplete="one-time-code"
            autoFocus
            required
            className="font-mono"
          />
        </div>
        <Button type="submit" className="w-full" disabled={busy}>
          {busy ? "Checking…" : "Continue"}
        </Button>
        <button
          type="button"
          className="text-sm text-foreground-muted hover:text-foreground"
          onClick={() => {
            setBackup(!backup);
            setCode("");
            setError("");
          }}
        >
          {backup ? "Use the code from my app" : "I can't use my app"}
        </button>
      </form>
    </AuthCard>
  );
}
