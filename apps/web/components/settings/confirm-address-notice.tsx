"use client";

import { useState } from "react";
import { toast } from "sonner";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { authClient } from "@/lib/auth-client";
import { errorMessage } from "@/lib/error-message";

/** Shown while the address is not confirmed. Only on servers that can send mail. */
export function ConfirmAddressNotice({ email, reason }: { email: string; reason: string }) {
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
    <Alert>
      <AlertDescription className="flex flex-wrap items-center justify-between gap-3">
        <span>
          {state === "sent"
            ? `We sent a link to ${email}. Open it to confirm the address.`
            : reason}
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
