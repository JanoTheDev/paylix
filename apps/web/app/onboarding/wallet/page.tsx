"use client";

import { useRouter } from "next/navigation";
import { useCallback, useEffect, useState } from "react";
import { OnboardingStepper } from "@/components/onboarding-stepper";
import { ErrorState, LoadingState } from "@/components/paykit";
import { loadSettings, type Settings } from "@/components/settings/load-settings";
import { PayoutForm } from "@/components/settings/payout-form";
import { errorMessage } from "@/lib/error-message";

export default function WalletPage() {
  const router = useRouter();
  const [settings, setSettings] = useState<Settings | null>(null);
  const [error, setError] = useState("");
  const next = () => router.push("/onboarding/invite");

  const load = useCallback(() => {
    setError("");
    loadSettings().then(setSettings, (err) => setError(errorMessage(err, "Could not load your settings.")));
  }, []);
  useEffect(load, [load]);

  return (
    <div className="space-y-8">
      <OnboardingStepper active="wallet" />
      <div className="space-y-2">
        <h1 className="text-2xl font-semibold text-foreground">Payout wallet</h1>
        <p className="text-sm text-foreground-muted">
          Payments settle to this address. You can change it later in Settings.
        </p>
      </div>
      {error ? (
        <ErrorState description={error} onRetry={load} />
      ) : settings ? (
        <PayoutForm
          walletAddress={settings.walletAddress}
          networks={settings.networks}
          livemode={settings.livemode}
          readOnly={settings.role === "member"}
          submitLabel="Continue"
          onSaved={next}
          actions={
            <button
              type="button"
              className="text-sm text-foreground-muted hover:text-foreground"
              onClick={next}
            >
              Skip for now
            </button>
          }
        />
      ) : (
        <LoadingState variant="detail" />
      )}
    </div>
  );
}
