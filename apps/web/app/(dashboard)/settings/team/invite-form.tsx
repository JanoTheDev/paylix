"use client";

import { type FormEvent, useState } from "react";
import { toast } from "sonner";
import { FormRow } from "@/components/paykit";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { authClient } from "@/lib/auth-client";
import { errorMessage } from "@/lib/error-message";
import { RoleSelect, type TeamRole } from "./role-select";

export function InviteForm({ mailIsSetUp, onInvited }: { mailIsSetUp: boolean; onInvited: () => void }) {
  const [email, setEmail] = useState("");
  const [role, setRole] = useState<TeamRole>("member");
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState("");

  async function onSubmit(e: FormEvent) {
    e.preventDefault();
    setSubmitting(true);
    setError("");
    const { data, error: failed } = await authClient.organization
      .inviteMember({ email, role })
      .catch((err: unknown) => ({ data: null, error: err }));
    setSubmitting(false);
    if (failed) {
      setError(errorMessage(failed, "Could not create the invitation. Please try again."));
      return;
    }
    // The server adds whether the mail went out; the library's type does not know it.
    if (data && "mailSent" in data && data.mailSent) toast.success(`Invitation sent to ${email}`);
    else if (mailIsSetUp) toast.warning("The mail could not be sent. Copy the link below and send it yourself.");
    else toast.success("Invitation created. Copy its link below and send it yourself.");
    setEmail("");
    onInvited();
  }

  return (
    <form onSubmit={onSubmit} className="space-y-3">
      <FormRow label="Email" htmlFor="team-invite-email">
        <div className="flex flex-col gap-2 sm:flex-row">
          <Input
            id="team-invite-email"
            type="email"
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            placeholder="teammate@example.com"
            required
          />
          <RoleSelect label="Role of the new member" value={role} onChange={setRole} />
          <Button type="submit" disabled={submitting}>
            {submitting ? "Inviting…" : "Invite"}
          </Button>
        </div>
      </FormRow>
      <p className="text-xs text-foreground-muted">
        Admins can also change the payout wallet, API keys, team and settings. Members cannot.
      </p>
      {error && (
        <Alert variant="destructive">
          <AlertDescription>{error}</AlertDescription>
        </Alert>
      )}
    </form>
  );
}
