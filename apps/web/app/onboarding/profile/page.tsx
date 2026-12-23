"use client";
import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { OnboardingStepper } from "@/components/onboarding-stepper";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { errorMessage } from "@/lib/error-message";

const EMPTY = {
  legalName: "",
  supportEmail: "",
  country: "",
  addressLine1: "",
  city: "",
  postalCode: "",
  taxId: "",
};

export default function ProfilePage() {
  const router = useRouter();
  const [form, setForm] = useState(EMPTY);
  const [saved, setSaved] = useState(EMPTY);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Coming back to this step must not empty what was saved. What was typed meanwhile wins.
  useEffect(() => {
    fetch("/api/settings")
      .then((res) => (res.ok ? res.json() : null))
      .then((body) => {
        const profile = body?.businessProfile;
        if (!profile) return;
        const loaded = Object.fromEntries(
          Object.keys(EMPTY).map((key) => [key, profile[key] ?? ""]),
        ) as typeof EMPTY;
        setSaved(loaded);
        setForm((typed) => ({
          ...loaded,
          ...Object.fromEntries(Object.entries(typed).filter(([, value]) => value)),
        }));
      })
      .catch(() => {});
  }, []);

  async function save() {
    setSubmitting(true);
    setError(null);
    const businessProfile = Object.fromEntries(
      Object.entries(form).filter(([key, value]) => value.trim() !== saved[key as keyof typeof EMPTY]),
    );
    try {
      if (Object.keys(businessProfile).length > 0) {
        const res = await fetch("/api/settings", {
          method: "PATCH",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ businessProfile }),
        });
        if (!res.ok) throw await res.json().catch(() => null);
      }
      router.push("/onboarding/wallet");
    } catch (err) {
      setError(errorMessage(err, "Could not save the profile. Please try again."));
      setSubmitting(false);
    }
  }

  return (
    <div className="space-y-8">
      <OnboardingStepper active="profile" />
      <div className="space-y-2">
        <h1 className="text-2xl font-semibold text-foreground">
          Company profile
        </h1>
        <p className="text-sm text-foreground-muted">
          Shown on invoices and receipts. You can change all of this later in
          Settings.
        </p>
      </div>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          save();
        }}
        className="space-y-4"
      >
        <div className="space-y-1.5">
          <Label htmlFor="legalName">Legal name</Label>
          <Input id="legalName" value={form.legalName} onChange={(e) => setForm({ ...form, legalName: e.target.value })} />
        </div>
        <div className="space-y-1.5">
          <Label htmlFor="supportEmail">Support email</Label>
          <Input id="supportEmail" type="email" value={form.supportEmail} aria-describedby="supportEmail-hint" onChange={(e) => setForm({ ...form, supportEmail: e.target.value })} />
          <p id="supportEmail-hint" className="text-xs text-foreground-muted">
            Your customers can ask here. Invoices are mailed only when there is a legal name and this address.
          </p>
        </div>
        <div className="space-y-1.5">
          <Label htmlFor="country">Country (ISO-2)</Label>
          <Input id="country" maxLength={2} value={form.country} onChange={(e) => setForm({ ...form, country: e.target.value.toUpperCase() })} />
        </div>
        <div className="space-y-1.5">
          <Label htmlFor="addressLine1">Address</Label>
          <Input id="addressLine1" value={form.addressLine1} onChange={(e) => setForm({ ...form, addressLine1: e.target.value })} />
        </div>
        <div className="grid grid-cols-2 gap-3">
          <div className="space-y-1.5">
            <Label htmlFor="city">City</Label>
            <Input id="city" value={form.city} onChange={(e) => setForm({ ...form, city: e.target.value })} />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="postalCode">Postal code</Label>
            <Input id="postalCode" value={form.postalCode} onChange={(e) => setForm({ ...form, postalCode: e.target.value })} />
          </div>
        </div>
        <div className="space-y-1.5">
          <Label htmlFor="taxId">Tax ID (optional)</Label>
          <Input id="taxId" value={form.taxId} onChange={(e) => setForm({ ...form, taxId: e.target.value })} />
        </div>
        {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
        <div className="flex items-center gap-3">
          <Button type="submit" disabled={submitting}>
            {submitting ? "Saving…" : "Continue"}
          </Button>
          <button
            type="button"
            className="text-sm text-foreground-muted hover:text-foreground"
            onClick={() => router.push("/onboarding/wallet")}
          >
            Skip for now
          </button>
        </div>
      </form>
    </div>
  );
}
