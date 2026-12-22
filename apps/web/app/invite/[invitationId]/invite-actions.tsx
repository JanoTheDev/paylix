"use client";

import { useState } from "react";
import { Button } from "@/components/ui/button";
import { authClient, signOut } from "@/lib/auth-client";
import { errorMessage } from "@/lib/error-message";

type Answer = { error: unknown };

/** A button for one request. `run` answers the way the login library does. */
function ActionButton({
  label,
  busyLabel,
  doneLabel,
  fallback,
  run,
  onDone,
}: {
  label: string;
  busyLabel: string;
  doneLabel?: string;
  fallback: string;
  run: () => Promise<Answer>;
  onDone?: () => void;
}) {
  const [state, setState] = useState<"idle" | "busy" | "done">("idle");
  const [error, setError] = useState("");
  async function click() {
    setState("busy");
    setError("");
    const { error: failed } = await run().catch((err: unknown) => ({ error: err }));
    if (failed) {
      setError(errorMessage(failed, fallback));
      setState("idle");
      return;
    }
    setState("done");
    onDone?.();
  }
  return (
    <>
      {error && (
        <p role="alert" className="text-sm text-destructive">
          {error}
        </p>
      )}
      <Button className="w-full" onClick={click} disabled={state !== "idle"}>
        {state === "idle" ? label : state === "busy" ? busyLabel : (doneLabel ?? busyLabel)}
      </Button>
    </>
  );
}

export function JoinTeam({ invitationId }: { invitationId: string }) {
  return (
    <ActionButton
      label="Join team"
      busyLabel="Joining…"
      fallback="Could not join the team. Please try again."
      run={() => authClient.organization.acceptInvitation({ invitationId })}
      onDone={() => window.location.assign("/overview")}
    />
  );
}

export function SignOut({ invitationId, email }: { invitationId: string; email: string }) {
  return (
    <ActionButton
      label="Sign out and continue"
      busyLabel="Signing out…"
      fallback="Could not sign you out. Please try again."
      run={() => signOut()}
      onDone={() =>
        window.location.assign(`/login?${new URLSearchParams({ invite: invitationId, email })}`)
      }
    />
  );
}

export function ConfirmAddress({ email, invitationId }: { email: string; invitationId: string }) {
  return (
    <ActionButton
      label="Send the link again"
      busyLabel="Sending…"
      doneLabel="Sent. Check your mail"
      fallback="Could not send the mail. Please try again."
      run={() =>
        authClient.sendVerificationEmail({ email, callbackURL: `/invite/${invitationId}` })
      }
    />
  );
}
