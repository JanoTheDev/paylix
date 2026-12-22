"use client";

import { QRCodeSVG } from "qrcode.react";
import { type FormEvent, type ReactNode, useState } from "react";
import { toast } from "sonner";
import { CopyableField, CopyIconButton, FormActions, FormRow, FormSection } from "@/components/paykit";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { authClient, twoFactor } from "@/lib/auth-client";
import { errorMessage } from "@/lib/error-message";

/** Shown while the address is not confirmed. Only on servers that can send mail. */
export function ConfirmAddressNotice({ email }: { email: string }) {
  const [state, setState] = useState<"idle" | "busy" | "sent">("idle");
  async function send() {
    setState("busy");
    const { error } = await authClient
      .sendVerificationEmail({ email, callbackURL: "/user/settings" })
      .catch((err: unknown) => ({ error: err }));
    if (error) toast.error(errorMessage(error, "Could not send the mail. Please try again."));
    setState(error ? "idle" : "sent");
  }
  return (
    <Alert className="mb-6">
      <AlertDescription className="flex flex-wrap items-center justify-between gap-3">
        <span>
          {state === "sent"
            ? `We sent a link to ${email}. Open it to confirm the address.`
            : "Your email address is not confirmed yet. You need that to join teams and for two-step login."}
        </span>
        {state !== "sent" && (
          <Button size="sm" variant="outline" onClick={send} disabled={state === "busy"}>
            {state === "busy" ? "Sending…" : "Send the link"}
          </Button>
        )}
      </AlertDescription>
    </Alert>
  );
}

export function PasswordSection() {
  const [current, setCurrent] = useState("");
  const [next, setNext] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  async function submit(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError("");
    const { error: failed } = await authClient
      .changePassword({ currentPassword: current, newPassword: next, revokeOtherSessions: true })
      .catch((err: unknown) => ({ error: err }));
    if (failed) setError(errorMessage(failed, "Could not change the password. Please try again."));
    else {
      setCurrent("");
      setNext("");
      toast.success("Password changed. Your other devices are signed out.");
    }
    setBusy(false);
  }

  return (
    <FormSection
      title="Password"
      description="Changing it signs you out on every other device."
    >
      <form onSubmit={submit} className="flex flex-col gap-5">
        <FormRow label="Current password" htmlFor="current-password">
          <Input
            id="current-password"
            type="password"
            autoComplete="current-password"
            value={current}
            onChange={(e) => setCurrent(e.target.value)}
            required
          />
        </FormRow>
        <FormRow label="New password" htmlFor="new-password" description="At least 8 characters.">
          <Input
            id="new-password"
            type="password"
            autoComplete="new-password"
            minLength={8}
            maxLength={128}
            value={next}
            onChange={(e) => setNext(e.target.value)}
            required
          />
        </FormRow>
        <Problem text={error} />
        <FormActions>
          <Button type="submit" disabled={busy}>
            {busy ? "Saving…" : "Change password"}
          </Button>
        </FormActions>
      </form>
    </FormSection>
  );
}

type Step =
  | { name: "password"; for: "on" | "off" | "codes" }
  | { name: "scan"; uri: string; codes: string[] }
  | { name: "codes"; codes: string[] };

const ASK = {
  on: { title: "Turn on two-step login", button: "Continue" },
  off: { title: "Turn off two-step login", button: "Turn off" },
  codes: { title: "Make new backup codes", button: "Make new codes" },
};

export function TwoStepSection({ enabled: initial }: { enabled: boolean }) {
  const [enabled, setEnabled] = useState(initial);
  const [step, setStep] = useState<Step | null>(null);

  async function withPassword(what: "on" | "off" | "codes", password: string) {
    const call = {
      on: twoFactor.enable,
      off: twoFactor.disable,
      codes: twoFactor.generateBackupCodes,
    }[what];
    const { data, error } = await call({ password });
    if (error) throw error;
    if (what === "off") {
      setEnabled(false);
      setStep(null);
      toast.success("Two-step login is off");
    } else if (what === "codes") setStep({ name: "codes", codes: data.backupCodes });
    else setStep({ name: "scan", uri: data.totpURI, codes: data.backupCodes });
  }

  async function confirmCode(code: string, codes: string[]) {
    const { error } = await twoFactor.verifyTotp({ code: code.replace(/\s/g, "") });
    if (error) throw error;
    setEnabled(true);
    setStep({ name: "codes", codes });
  }

  return (
    <FormSection
      title="Two-step login"
      description="Besides your password, signing in asks for a code from an app on your phone."
    >
      <div className="flex flex-wrap items-center gap-3">
        <Badge variant={enabled ? "success" : "secondary"}>{enabled ? "On" : "Off"}</Badge>
        {enabled ? (
          <>
            <Button variant="outline" onClick={() => setStep({ name: "password", for: "codes" })}>
              New backup codes
            </Button>
            <Button variant="outline" onClick={() => setStep({ name: "password", for: "off" })}>
              Turn off
            </Button>
          </>
        ) : (
          <Button onClick={() => setStep({ name: "password", for: "on" })}>Turn on</Button>
        )}
      </div>

      <Dialog open={step !== null} onOpenChange={(open) => !open && setStep(null)}>
        <DialogContent className="max-h-[calc(100dvh-2rem)] overflow-y-auto border-border bg-surface-1 sm:max-w-[440px]">
          {step?.name === "password" && (
            <OneField
              key="password"
              title={ASK[step.for].title}
              description="Enter your password to continue."
              label="Password"
              input={{ type: "password", autoComplete: "current-password" }}
              button={ASK[step.for].button}
              onSubmit={(password) => withPassword(step.for, password)}
            />
          )}
          {step?.name === "scan" && (
            <OneField
              key="scan"
              title="Scan this code"
              description="Open an authenticator app, for example Google Authenticator or 1Password, add an account and scan the code. Then enter the 6 digits it shows."
              label="Code from the app"
              input={{ inputMode: "numeric", autoComplete: "one-time-code", className: "font-mono" }}
              button="Turn on"
              onSubmit={(code) => confirmCode(code, step.codes)}
            >
              {/* Black on white in both themes: phones cannot read it the other way round. */}
              <div className="mx-auto rounded-md bg-white p-3">
                <QRCodeSVG value={step.uri} size={176} title="Code for your authenticator app" />
              </div>
              <CopyableField
                label="Or type this key"
                value={new URL(step.uri).searchParams.get("secret") ?? ""}
              />
            </OneField>
          )}
          {step?.name === "codes" && (
            <>
              <DialogHeader>
                <DialogTitle>Save your backup codes</DialogTitle>
                <DialogDescription>
                  Each one signs you in once when you do not have your phone. You will not see them
                  again.
                </DialogDescription>
              </DialogHeader>
              <div className="flex items-start gap-2 rounded-md border border-border bg-surface-2 p-3">
                <ul className="grid flex-1 grid-cols-2 gap-1 font-mono text-sm">
                  {step.codes.map((code) => (
                    <li key={code}>{code}</li>
                  ))}
                </ul>
                <CopyIconButton value={step.codes.join("\n")} label="Copy the backup codes" />
              </div>
              <Button onClick={() => setStep(null)}>I&apos;ve saved them</Button>
            </>
          )}
        </DialogContent>
      </Dialog>
    </FormSection>
  );
}

/** A dialog's content with one question. `onSubmit` throws when the answer is wrong. */
function OneField({
  title,
  description,
  label,
  input,
  button,
  onSubmit,
  children,
}: {
  title: string;
  description: string;
  label: string;
  input: React.ComponentProps<"input">;
  button: string;
  onSubmit: (value: string) => Promise<void>;
  children?: ReactNode;
}) {
  const [value, setValue] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  async function submit(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError("");
    try {
      await onSubmit(value);
    } catch (err) {
      setError(errorMessage(err, "That did not work. Please try again."));
    }
    setBusy(false);
  }
  return (
    <form onSubmit={submit} className="grid min-w-0 gap-4">
      <DialogHeader>
        <DialogTitle>{title}</DialogTitle>
        <DialogDescription>{description}</DialogDescription>
      </DialogHeader>
      {children}
      <div className="flex flex-col gap-2">
        <Label htmlFor="one-field">{label}</Label>
        <Input id="one-field" value={value} onChange={(e) => setValue(e.target.value)} required {...input} />
      </div>
      <Problem text={error} />
      <Button type="submit" disabled={busy}>
        {busy ? "Working…" : button}
      </Button>
    </form>
  );
}

function Problem({ text }: { text: string }) {
  return text ? (
    <p role="alert" className="text-sm text-destructive">
      {text}
    </p>
  ) : null;
}
