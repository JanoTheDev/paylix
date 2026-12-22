"use client";
import { useState } from "react";
import { PageHeader, PageShell } from "@/components/paykit";
import { useWorkspace } from "@/components/workspace";
import { authClient } from "@/lib/auth-client";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { errorMessage } from "@/lib/error-message";
import { slugify } from "@/lib/slug";

export default function NewTeamPage() {
  const { leaveTo } = useWorkspace();
  const [name, setName] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function onSubmit(e: React.FormEvent) {
    e.preventDefault();
    setSubmitting(true);
    setError(null);
    try {
      // The slug must be unique, and a name without Latin letters gives none.
      const slug = [slugify(name), crypto.randomUUID().slice(0, 4)].filter(Boolean).join("-");
      // The new team is the active one from here on.
      const { error: failed } = await authClient.organization.create({ name, slug });
      if (failed) throw failed;
    } catch (err) {
      setError(errorMessage(err, "Could not create the team. Please try again."));
      setSubmitting(false);
      return;
    }
    leaveTo("/overview");
  }

  return (
    <PageShell size="sm">
      <PageHeader title="Create another team" description="It has its own products, payments and settings." />
      <form onSubmit={onSubmit} className="max-w-md space-y-4">
        <div className="space-y-1.5">
          <Label htmlFor="name">Team name</Label>
          <Input id="name" value={name} onChange={(e) => setName(e.target.value)} required />
        </div>
        {error && (
          <p role="alert" className="text-sm text-destructive">
            {error}
          </p>
        )}
        <Button type="submit" disabled={submitting || !name.trim()}>
          {submitting ? "Creating…" : "Create"}
        </Button>
      </form>
    </PageShell>
  );
}
