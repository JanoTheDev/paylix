"use client";

import { useState } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { FormSection, FormRow, FormActions } from "@/components/paykit";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { errorMessage } from "@/lib/error-message";

export interface BusinessProfile {
  legalName: string;
  addressLine1: string;
  addressLine2: string | null;
  city: string;
  postalCode: string;
  country: string;
  taxId: string | null;
  supportEmail: string;
  logoUrl: string | null;
  invoicePrefix: string;
  invoiceFooter: string | null;
}

interface Props {
  initial: BusinessProfile;
  readOnly?: boolean;
}

export function BusinessProfileSection({ initial, readOnly = false }: Props) {
  const [saved, setSaved] = useState(initial);
  const [profile, setProfile] = useState<BusinessProfile>(initial);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string>("");
  const [uploading, setUploading] = useState(false);

  function update<K extends keyof BusinessProfile>(
    key: K,
    value: BusinessProfile[K],
  ) {
    setProfile((p) => ({ ...p, [key]: value }));
  }

  async function save() {
    // Only what changed, so that two people editing do not undo each other.
    const changed = Object.fromEntries(
      Object.entries(profile).filter(([key, value]) => value !== saved[key as keyof BusinessProfile]),
    );
    if (Object.keys(changed).length === 0) {
      toast.success("Business profile saved");
      return;
    }
    setSaving(true);
    setError("");
    try {
      const res = await fetch("/api/settings", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ businessProfile: changed }),
      });
      if (!res.ok) throw await res.json().catch(() => null);
      setSaved(profile);
      toast.success("Business profile saved");
    } catch (err) {
      setError(errorMessage(err, "Could not save the business profile. Please try again."));
    } finally {
      setSaving(false);
    }
  }

  async function onLogoChange(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    if (!file) return;
    setUploading(true);
    setError("");
    try {
      const fd = new FormData();
      fd.append("file", file);
      const res = await fetch("/api/upload/logo", {
        method: "POST",
        body: fd,
      });
      if (!res.ok) throw await res.json().catch(() => null);
      const { url } = await res.json();
      update("logoUrl", url);
      toast.success("Logo uploaded. Save to use it.");
    } catch (err) {
      setError(errorMessage(err, "Could not upload the logo. Please try again."));
    } finally {
      setUploading(false);
      e.target.value = "";
    }
  }

  return (
    <FormSection
      title="Business Profile"
      description="Appears on every invoice sent to your customers. Keep this accurate — invoices are legal documents and these fields cannot be edited once issued."
    >
      <fieldset disabled={readOnly} className="flex min-w-0 flex-col gap-5">
        <FormRow label="Legal business name" htmlFor="bp-legal">
          <Input
            id="bp-legal"
            value={profile.legalName}
            onChange={(e) => update("legalName", e.target.value)}
          />
        </FormRow>
        <FormRow label="Address line 1" htmlFor="bp-addr1">
          <Input
            id="bp-addr1"
            value={profile.addressLine1}
            onChange={(e) => update("addressLine1", e.target.value)}
          />
        </FormRow>
        <FormRow label="Address line 2" htmlFor="bp-addr2">
          <Input
            id="bp-addr2"
            value={profile.addressLine2 ?? ""}
            onChange={(e) => update("addressLine2", e.target.value || null)}
          />
        </FormRow>
        <FormRow label="City" htmlFor="bp-city">
          <Input
            id="bp-city"
            value={profile.city}
            onChange={(e) => update("city", e.target.value)}
          />
        </FormRow>
        <FormRow label="Postal code" htmlFor="bp-zip">
          <Input
            id="bp-zip"
            value={profile.postalCode}
            onChange={(e) => update("postalCode", e.target.value)}
          />
        </FormRow>
        <FormRow label="Country (ISO code)" htmlFor="bp-country">
          <Input
            id="bp-country"
            placeholder="GB"
            maxLength={2}
            value={profile.country}
            onChange={(e) => update("country", e.target.value.toUpperCase())}
          />
        </FormRow>
        <FormRow label="Tax / VAT ID" htmlFor="bp-tax">
          <Input
            id="bp-tax"
            value={profile.taxId ?? ""}
            onChange={(e) => update("taxId", e.target.value || null)}
          />
        </FormRow>
        <FormRow label="Support email" htmlFor="bp-support">
          <Input
            id="bp-support"
            type="email"
            value={profile.supportEmail}
            onChange={(e) => update("supportEmail", e.target.value)}
          />
        </FormRow>
        <FormRow label="Logo" htmlFor="bp-logo">
          <div className="flex flex-col gap-2">
            {profile.logoUrl && (
              // eslint-disable-next-line @next/next/no-img-element
              <img
                src={profile.logoUrl}
                alt="Logo preview"
                className="h-16 w-auto rounded border border-border bg-surface-1 object-contain p-1"
              />
            )}
            <Input
              id="bp-logo"
              type="file"
              accept="image/png,image/jpeg,image/webp"
              onChange={onLogoChange}
              disabled={uploading}
            />
            <p className="text-[11px] leading-relaxed text-foreground-muted">
              PNG, JPG or WebP. Max 512 KB.
            </p>
          </div>
        </FormRow>
        <FormRow label="Invoice number prefix" htmlFor="bp-prefix">
          <Input
            id="bp-prefix"
            value={profile.invoicePrefix}
            onChange={(e) => update("invoicePrefix", e.target.value)}
          />
        </FormRow>
        <FormRow label="Invoice footer (optional)" htmlFor="bp-footer">
          <Input
            id="bp-footer"
            value={profile.invoiceFooter ?? ""}
            onChange={(e) => update("invoiceFooter", e.target.value || null)}
          />
        </FormRow>
      </fieldset>
      {error && (
        <Alert variant="destructive">
          <AlertDescription>{error}</AlertDescription>
        </Alert>
      )}
      <FormActions>
        {readOnly ? (
          <p className="text-sm text-foreground-muted">Only an owner or admin can change this.</p>
        ) : (
          <Button onClick={save} disabled={saving || uploading}>
            {saving ? "Saving…" : "Save"}
          </Button>
        )}
      </FormActions>
    </FormSection>
  );
}
