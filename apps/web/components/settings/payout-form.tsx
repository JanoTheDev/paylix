"use client";

import { type FormEvent, type ReactNode, useState } from "react";
import { FormActions, FormRow, FormSection } from "@/components/paykit";
import { useSaveSettings } from "@/components/settings/use-save-settings";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";
import { errorMessage } from "@/lib/error-message";

/** One entry of `networks` in GET /api/settings. */
export interface PayoutNetwork {
  networkKey: string;
  chainName: string;
  enabled: boolean;
  usesDefault: boolean;
  overrideAddress: string | null;
  environment: "mainnet" | "testnet";
  tokens: { symbol: string; bridged: boolean; usable: boolean }[];
}

const ADDRESS = /^0x[a-fA-F0-9]{40}$/;
const HINT = "It must start with 0x and be 42 characters.";

/** Where payments go: the team's wallet, and which networks it takes. Sends only what changed. */
export function PayoutForm({
  walletAddress: savedWallet,
  networks: savedNetworks,
  livemode,
  readOnly = false,
  submitLabel = "Save",
  onSaved,
  actions,
}: {
  walletAddress: string | null;
  networks: PayoutNetwork[];
  livemode: boolean;
  readOnly?: boolean;
  submitLabel?: string;
  onSaved: () => void;
  actions?: ReactNode;
}) {
  const [saved, setSaved] = useState({ wallet: savedWallet ?? "", networks: savedNetworks });
  const [wallet, setWallet] = useState(saved.wallet);
  const [networks, setNetworks] = useState(savedNetworks);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const { save, dialog } = useSaveSettings();

  const update = (key: string, change: Partial<PayoutNetwork>) =>
    setNetworks((all) => all.map((n) => (n.networkKey === key ? { ...n, ...change } : n)));

  function problem(): string | null {
    if (wallet.trim() && !ADDRESS.test(wallet.trim())) return `The payout wallet is not an address. ${HINT}`;
    for (const n of networks) {
      if (n.usesDefault) {
        if (n.enabled && !wallet.trim()) return `Enter a payout wallet, or switch ${n.chainName} off.`;
      } else if (n.overrideAddress?.trim() ? !ADDRESS.test(n.overrideAddress.trim()) : n.enabled) {
        // The field of a network that is off is not on screen, so it may stay empty.
        return `Enter the wallet for ${n.chainName}. ${HINT}`;
      }
    }
    return null;
  }

  async function submit(e: FormEvent) {
    e.preventDefault();
    const wrong = problem();
    setError(wrong ?? "");
    if (wrong) return;

    const now = networks.map((n) => ({
      ...n,
      overrideAddress: n.usesDefault ? null : n.overrideAddress?.trim() || null,
    }));
    const changed = now.filter((n, i) => {
      const before = saved.networks[i];
      return n.enabled !== before.enabled || n.overrideAddress !== before.overrideAddress;
    });
    const body = {
      ...(wallet.trim() !== saved.wallet && { walletAddress: wallet.trim() }),
      ...(changed.length > 0 && {
        networks: changed.map(({ networkKey, enabled, overrideAddress }) => ({
          networkKey,
          enabled,
          overrideAddress,
        })),
      }),
    };
    setBusy(true);
    try {
      if (Object.keys(body).length > 0) await save(body);
      setSaved({ wallet: wallet.trim(), networks: now });
      onSaved();
    } catch (err) {
      setError(errorMessage(err, "Could not save. Please try again."));
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      {/* Outside the form: a dialog's own form must not submit this one. */}
      {dialog}
      <form onSubmit={submit} className="space-y-6">
        <FormSection
          title="Default payout wallet"
          description="Where customer payments land, on every network you do not give its own wallet below."
        >
          <div className="flex flex-wrap items-center gap-2">
            <Badge variant={livemode ? "success" : "info"}>
              {livemode ? "Live mode (mainnet)" : "Test mode (testnet)"}
            </Badge>
            <span className="text-xs text-foreground-muted">
              {livemode
                ? "Payments settle in real funds. Use a hardware wallet or Safe multisig here."
                : "Test mode: payments use mock USDC with no real value."}
            </span>
          </div>
          <FormRow label="Wallet address" htmlFor="wallet-address">
            <Input
              id="wallet-address"
              value={wallet}
              onChange={(e) => setWallet(e.target.value)}
              placeholder="0x…"
              autoComplete="off"
              spellCheck={false}
              disabled={readOnly}
              className="font-mono"
            />
            <p className="mt-1 text-xs text-foreground-muted">
              The address of a wallet you control, for example from MetaMask, Rabby or a Safe
              multisig. Never the address of an exchange account.
            </p>
          </FormRow>
        </FormSection>

        <FormSection
          title="Networks"
          description="Turning a network on lets you price products in its tokens."
        >
          <div className="flex flex-col gap-3">
            {networks.map((n) => (
              <NetworkCard
                key={n.networkKey}
                network={n}
                readOnly={readOnly}
                onChange={(change) => update(n.networkKey, change)}
              />
            ))}
            {networks.every((n) => !n.enabled) && (
              <Alert>
                <AlertDescription>
                  No network is on. Turn on at least one to create products.
                </AlertDescription>
              </Alert>
            )}
          </div>
        </FormSection>

        {error && (
          <Alert variant="destructive">
            <AlertDescription>{error}</AlertDescription>
          </Alert>
        )}
        <FormActions>
          {actions}
          {readOnly ? (
            <p className="text-sm text-foreground-muted">Only an owner or admin can change this.</p>
          ) : (
            <Button type="submit" disabled={busy}>
              {busy ? "Saving…" : submitLabel}
            </Button>
          )}
        </FormActions>
      </form>
    </>
  );
}

function NetworkCard({
  network: n,
  readOnly,
  onChange,
}: {
  network: PayoutNetwork;
  readOnly: boolean;
  onChange: (change: Partial<PayoutNetwork>) => void;
}) {
  return (
    <div className="rounded-lg border border-border bg-surface-1 p-4">
      <div className="flex items-start justify-between gap-4">
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-sm font-medium">{n.chainName}</span>
            <Badge variant={n.environment === "mainnet" ? "success" : "info"}>
              {n.environment === "mainnet" ? "Mainnet" : "Testnet"}
            </Badge>
          </div>
          <div className="mt-2 flex flex-wrap items-center gap-1.5">
            {n.tokens
              .filter((t) => t.usable)
              .map((t) => (
                <span
                  key={t.symbol}
                  className="inline-flex items-center rounded-full border border-border px-2 py-0.5 text-[11px] text-foreground"
                >
                  {t.symbol}
                  {t.bridged && <span className="ml-1 text-foreground-muted">(bridged)</span>}
                </span>
              ))}
          </div>
        </div>
        <Switch
          checked={n.enabled}
          disabled={readOnly}
          onCheckedChange={(enabled) => onChange({ enabled })}
          aria-label={`Take payments on ${n.chainName}`}
        />
      </div>

      {n.enabled && (
        <fieldset disabled={readOnly} className="mt-3 flex min-w-0 flex-col gap-2 border-t border-border/50 pt-3">
          <legend className="sr-only">Payout wallet for {n.chainName}</legend>
          <div className="flex flex-wrap gap-4 text-xs">
            {[true, false].map((usesDefault) => (
              <label key={String(usesDefault)} className="flex items-center gap-2">
                <input
                  type="radio"
                  name={`wallet-${n.networkKey}`}
                  checked={n.usesDefault === usesDefault}
                  onChange={() => onChange({ usesDefault })}
                />
                {usesDefault ? "Use the default wallet" : "Use a different wallet here"}
              </label>
            ))}
          </div>
          {!n.usesDefault && (
            <Input
              aria-label={`Wallet for ${n.chainName}`}
              placeholder="0x…"
              autoComplete="off"
              spellCheck={false}
              value={n.overrideAddress ?? ""}
              onChange={(e) => onChange({ overrideAddress: e.target.value })}
              className="font-mono text-xs"
            />
          )}
        </fieldset>
      )}
    </div>
  );
}
