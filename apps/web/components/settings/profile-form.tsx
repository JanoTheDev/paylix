"use client";

import { useRouter } from "next/navigation";
import { type FormEvent, useState } from "react";
import { toast } from "sonner";
import { FormActions, FormRow, FormSection } from "@/components/paykit";
import { useSaveSettings } from "@/components/settings/use-save-settings";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { useWorkspace } from "@/components/workspace";
import { signOut } from "@/lib/auth-client";
import { errorMessage } from "@/lib/error-message";

export function NameForm({ name: initial, email }: { name: string; email: string }) {
  const router = useRouter();
  const [name, setName] = useState(initial);
  const [saving, setSaving] = useState(false);
  const { save } = useSaveSettings();

  async function submit(e: FormEvent) {
    e.preventDefault();
    setSaving(true);
    try {
      await save({ name });
      toast.success("Name updated");
      // The menu shows it too.
      router.refresh();
    } catch (err) {
      toast.error(errorMessage(err, "Could not save. Please try again."));
    } finally {
      setSaving(false);
    }
  }

  return (
    <FormSection title="Profile" description="Your display name and email address.">
      <form onSubmit={submit} className="flex flex-col gap-5">
        <FormRow label="Name" htmlFor="account-name">
          <Input
            id="account-name"
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder="Your name"
            maxLength={100}
            required
          />
        </FormRow>
        <FormRow label="Email" htmlFor="account-email">
          <Input id="account-email" value={email} disabled />
          <p className="mt-1 text-xs text-foreground-muted">
            It cannot be changed here. Ask the operator of this server.
          </p>
        </FormRow>
        <FormActions>
          <Button type="submit" disabled={saving || !name.trim()}>
            {saving ? "Saving…" : "Save"}
          </Button>
        </FormActions>
      </form>
    </FormSection>
  );
}

export function SignOutButton() {
  const { leaveTo } = useWorkspace();
  const [busy, setBusy] = useState(false);
  async function leave() {
    setBusy(true);
    const { error } = await signOut().catch((err: unknown) => ({ error: err }));
    if (!error) return leaveTo("/login");
    toast.error(errorMessage(error, "Could not sign you out. Please try again."));
    setBusy(false);
  }
  return (
    <Button variant="outline" onClick={leave} disabled={busy}>
      {busy ? "Signing out…" : "Sign out"}
    </Button>
  );
}
