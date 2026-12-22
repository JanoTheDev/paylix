"use client";

import { type FormEvent, useState } from "react";
import { toast } from "sonner";
import { CopyableField, FormRow } from "@/components/paykit";
import { useConfirmPassword } from "@/components/settings/confirm-password";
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
  const [toPassOn, setToPassOn] = useState<{ email: string; link: string } | null>(null);
  const { confirm, dialog } = useConfirmPassword();

  async function onSubmit(e: FormEvent) {
    e.preventDefault();
    setSubmitting(true);
    setError("");
    setToPassOn(null);
    try {
      const { id, mailSent } = await confirm(async (currentPassword) => {
        const { data, error: failed } = await authClient.organization.inviteMember({
          email,
          role,
          ...{ currentPassword },
        });
        if (failed) throw failed;
        // The server adds whether the mail went out; the library's type does not know it.
        return data as typeof data & { mailSent: boolean };
      });
      if (mailSent) toast.success(`Invitation sent to ${email}`);
      else {
        if (mailIsSetUp) toast.warning("The mail could not be sent. Pass the link on yourself.");
        setToPassOn({ email, link: `${window.location.origin}/invite/${id}` });
      }
      setEmail("");
      onInvited();
    } catch (err) {
      setError(errorMessage(err, "Could not create the invitation. Please try again."));
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <>
      {dialog}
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
        {toPassOn && (
          <CopyableField label={`Link for ${toPassOn.email}. Pass it on yourself.`} value={toPassOn.link} />
        )}
      </form>
    </>
  );
}
