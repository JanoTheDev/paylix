"use client";

import { useState } from "react";
import { toast } from "sonner";
import { MetadataEditor } from "@/components/metadata-editor";
import { useRefresh } from "@/components/refresh";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { errorMessage } from "@/lib/error-message";
import { send } from "@/lib/send";
import { Field } from "../../form-dialog";

export interface Profile {
  id: string;
  firstName: string | null;
  lastName: string | null;
  email: string | null;
  phone: string | null;
  walletAddress: string | null;
  country: string | null;
  taxId: string | null;
  metadata: Record<string, string>;
}

const FIELDS = [
  ["firstName", "First name", 100],
  ["lastName", "Last name", 100],
  ["email", "Email", 320],
  ["phone", "Phone", 50],
  ["walletAddress", "Wallet address", 100],
  ["country", "Country (two letters)", 2],
  ["taxId", "Tax or VAT ID", 100],
] as const;

export function CustomerProfile({ customer }: { customer: Profile }) {
  const refresh = useRefresh();
  const [metadata, setMetadata] = useState(customer.metadata);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");

  async function save(form: HTMLFormElement) {
    const data = new FormData(form);
    setSaving(true);
    setError("");
    try {
      const values = FIELDS.map(([name]) => {
        const text = String(data.get(name) ?? "").trim();
        return [name, (name === "country" ? text.toUpperCase() : text) || null];
      });
      await send("PATCH", `/api/customers/${customer.id}`, {
        ...Object.fromEntries(values),
        metadata,
      });
      toast.success("Customer saved");
      refresh();
    } catch (err) {
      setError(errorMessage(err, "The customer could not be saved. Please try again."));
    } finally {
      setSaving(false);
    }
  }

  return (
    <form
      className="flex flex-col gap-4 rounded-lg border border-border bg-surface-1 p-5"
      onSubmit={(e) => {
        e.preventDefault();
        void save(e.currentTarget);
      }}
    >
      {error && (
        <Alert variant="destructive" role="alert">
          <AlertDescription>{error}</AlertDescription>
        </Alert>
      )}
      <div className="grid gap-4 sm:grid-cols-2">
        {FIELDS.map(([name, label, maxLength]) => (
          <Field
            key={name}
            label={label}
            name={name}
            type={name === "email" ? "email" : "text"}
            minLength={name === "country" ? 2 : undefined}
            maxLength={maxLength}
            defaultValue={customer[name] ?? ""}
            className={name === "walletAddress" ? "font-mono text-xs" : undefined}
          />
        ))}
      </div>
      <MetadataEditor
        value={metadata}
        onChange={setMetadata}
        description="Your own notes on this customer. The API shows them too."
      />
      <div>
        <Button type="submit" disabled={saving}>
          {saving ? "Saving…" : "Save"}
        </Button>
      </div>
    </form>
  );
}
