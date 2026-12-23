"use client";

import { useRouter } from "next/navigation";
import { type FormEvent, useEffect, useState } from "react";
import { OnboardingStepper } from "@/components/onboarding-stepper";
import { CopyableField } from "@/components/paykit/copyable-field";
import { useRefresh } from "@/components/refresh";
import { ConfirmAddressNotice } from "@/components/settings/confirm-address-notice";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { authClient } from "@/lib/auth-client";
import { errorMessage } from "@/lib/error-message";

type Row = { id: string; email: string; error?: string; link?: string };

const makeRow = (): Row => ({ id: crypto.randomUUID(), email: "" });

async function invite(row: Row): Promise<Row> {
  const email = row.email.trim();
  if (!email || row.link) return row;
  try {
    const { data, error } = await authClient.organization.inviteMember({ email, role: "member" });
    if (error) throw error;
    // The server adds whether the mail went out. If not, the link has to be passed on by hand.
    const mailed = "mailSent" in data && data.mailSent;
    if (mailed) return { ...row, email: "" };
    return { ...row, error: undefined, link: `${window.location.origin}/invite/${data.id}` };
  } catch (err) {
    return { ...row, error: errorMessage(err, "Could not invite this address.") };
  }
}

export default function InvitePage() {
  const router = useRouter();
  const refresh = useRefresh();
  const [rows, setRows] = useState(() => [makeRow(), makeRow(), makeRow()]);
  const [submitting, setSubmitting] = useState(false);
  const [addressToConfirm, setAddressToConfirm] = useState<string | null>(null);
  /** The dashboard may be kept from before the setup. */
  function toDashboard() {
    router.push("/overview");
    refresh();
  }
  const links = rows.filter((r) => r.link);

  // Without this the server still says it, for each address.
  useEffect(() => {
    fetch("/api/settings/team")
      .then((res) => res.json())
      .then((team) => setAddressToConfirm(team.addressToConfirm ?? null))
      .catch(() => {});
  }, []);

  async function save(e: FormEvent) {
    e.preventDefault();
    setSubmitting(true);
    const done = await Promise.all(rows.map(invite));
    if (done.some((r) => r.error || r.link)) {
      // Whoever got a mail is off the list, so sending again invites nobody twice.
      setRows(done.filter((r) => r.email));
      setSubmitting(false);
    } else {
      toDashboard();
    }
  }

  return (
    <div className="space-y-8">
      <OnboardingStepper active="invite" />
      <div className="space-y-2">
        <h1 className="text-2xl font-semibold text-foreground">Invite your team</h1>
        <p className="text-sm text-foreground-muted">
          They join as members: they can work with products, customers and payments, but not change
          the payout wallet, API keys, team or settings. You can make someone an admin later.
        </p>
      </div>

      {links.length > 0 && (
        <div className="space-y-3">
          <p className="text-sm text-foreground">
            No mail was sent. Pass these links on yourself. Each works only for its own address.
          </p>
          {links.map((r) => (
            <CopyableField key={r.id} label={r.email} value={r.link ?? ""} />
          ))}
        </div>
      )}

      {addressToConfirm && (
        <ConfirmAddressNotice
          email={addressToConfirm}
          reason="Invitations are mailed in your name, so confirm your own address first. You can also invite people later, in Settings."
        />
      )}

      <form onSubmit={save} className="space-y-8">
        {/* What is typed while the others are being sent would be lost. */}
        <fieldset disabled={submitting} className="min-w-0 space-y-3">
          <legend className="sr-only">Email addresses</legend>
          {rows
            .filter((r) => !r.link)
            .map((row, i) => (
              <div key={row.id} className="space-y-1">
                <Input
                  type="email"
                  aria-label={`Email of teammate ${i + 1}`}
                  aria-invalid={Boolean(row.error)}
                  value={row.email}
                  onChange={(e) =>
                    setRows(rows.map((r) => (r.id === row.id ? { id: r.id, email: e.target.value } : r)))
                  }
                  placeholder="teammate@example.com"
                />
                {row.error && (
                  <p role="alert" className="text-sm text-destructive">
                    {row.error}
                  </p>
                )}
              </div>
            ))}
          <button
            type="button"
            onClick={() => setRows([...rows, makeRow()])}
            className="text-sm text-foreground-muted hover:text-foreground"
          >
            + Add another
          </button>
        </fieldset>
        <div className="flex items-center gap-3">
          <Button type="submit" disabled={submitting}>
            {submitting ? "Inviting…" : "Invite"}
          </Button>
          <button
            type="button"
            className="text-sm text-foreground-muted hover:text-foreground"
            onClick={toDashboard}
          >
            {links.length > 0 ? "Go to dashboard" : "Skip for now"}
          </button>
        </div>
      </form>
    </div>
  );
}
