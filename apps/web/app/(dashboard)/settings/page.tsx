"use client";

import {
  DEFAULT_NOTIFICATION_PREFERENCES,
  NOTIFICATION_KINDS,
  type NotificationKind,
} from "@paylix/db/notification-kinds";
import { useCallback, useEffect, useState } from "react";
import { toast } from "sonner";
import {
  ErrorState,
  FormActions,
  FormSection,
  LoadingState,
  PageHeader,
  PageShell,
} from "@/components/paykit";
import { BusinessProfileSection } from "@/components/settings/business-profile-section";
import { loadSettings, type Settings } from "@/components/settings/load-settings";
import { PayoutForm } from "@/components/settings/payout-form";
import { TeamTabContent } from "@/components/settings/team-tab-content";
import { useSaveSettings } from "@/components/settings/use-save-settings";
import { Button } from "@/components/ui/button";
import { Switch } from "@/components/ui/switch";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { errorMessage } from "@/lib/error-message";

const NOTIFICATION_LABELS: Record<
  NotificationKind,
  { label: string; description: string }
> = {
  invoice: {
    label: "Invoice receipts",
    description: "Sent after every confirmed payment — one-time and subscription charges.",
  },
  trialStarted: {
    label: "Trial started",
    description: "Sent when a customer starts a free trial.",
  },
  trialEndingSoon: {
    label: "Trial ending soon",
    description: "Sent a few days before a trial converts to a paid subscription.",
  },
  trialConverted: {
    label: "Trial converted receipt",
    description: "Sent after the first real charge that follows a successful trial conversion.",
  },
  trialFailed: {
    label: "Trial conversion failed",
    description: "Sent when we can't charge the first payment after a trial ends.",
  },
  subscriptionCreated: {
    label: "Subscription activated",
    description: "Sent when a subscription successfully starts.",
  },
  subscriptionCancelled: {
    label: "Subscription cancelled",
    description: "Sent when a subscription is cancelled by either party.",
  },
  paymentReceipt: {
    label: "Recurring charge receipt",
    description: "Sent after each successful subscription renewal charge.",
  },
  pastDue: {
    label: "Past-due reminder",
    description: "Sent when a recurring charge fails and the subscription needs attention.",
  },
  checkoutRecovery: {
    label: "Abandonment recovery",
    description: "Sent to buyers who left their checkout without paying, once their session was idle for over an hour.",
  },
  renewalReminder: {
    label: "Renewal reminder",
    description: "Sent to subscribers a few days before the next charge.",
  },
  paymentRequest: {
    label: "Payment requests",
    description: "Sent to a customer when you bill them, and again around the due date.",
  },
  merchantPayment: {
    label: "To your team: payment received",
    description: "Sent to owners and admins after each confirmed payment.",
  },
  merchantRenewalFailed: {
    label: "To your team: renewal failed",
    description: "Sent to owners and admins when a subscriber's charge does not go through.",
  },
  merchantRefundRequested: {
    label: "To your team: refund requested",
    description: "Sent to owners and admins when a customer asks for a refund.",
  },
  merchantWebhookFailing: {
    label: "To your team: webhook failing",
    description: "Sent to owners and admins when one of your endpoints stops answering.",
  },
};

const CHECKOUT_FIELDS: { key: keyof Settings["checkoutFieldDefaults"]; label: string }[] = [
  { key: "firstName", label: "First Name" },
  { key: "lastName", label: "Last Name" },
  { key: "email", label: "Email" },
  { key: "phone", label: "Phone" },
];

export default function SettingsPage() {
  const [settings, setSettings] = useState<Settings | null>(null);
  const [error, setError] = useState("");

  const load = useCallback(() => {
    setError("");
    loadSettings().then(setSettings, (err) => setError(errorMessage(err, "Could not load your settings.")));
  }, []);
  useEffect(load, [load]);

  return (
    <PageShell>
      <PageHeader title="Settings" description="Manage your organization." />
      {error ? (
        <ErrorState description={error} onRetry={load} />
      ) : settings ? (
        <SettingsTabs settings={settings} />
      ) : (
        <LoadingState variant="detail" />
      )}
    </PageShell>
  );
}

function SettingsTabs({ settings }: { settings: Settings }) {
  const readOnly = settings.role === "member";
  // Closing a tab must not throw away what was typed there: every tab stays in the page.
  const tab = { forceMount: true, className: "data-[state=inactive]:hidden" } as const;
  return (
    <Tabs defaultValue="payments" className="w-full">
      <div className="mb-6 max-w-full overflow-x-auto">
        <TabsList>
          <TabsTrigger value="payments">Payments</TabsTrigger>
          <TabsTrigger value="team">Team</TabsTrigger>
          <TabsTrigger value="business">Business Profile</TabsTrigger>
          <TabsTrigger value="checkout">Checkout Defaults</TabsTrigger>
          <TabsTrigger value="notifications">Notifications</TabsTrigger>
        </TabsList>
      </div>
      <TabsContent value="payments" {...tab}>
        <PayoutForm
          walletAddress={settings.walletAddress}
          networks={settings.networks}
          livemode={settings.livemode}
          readOnly={readOnly}
          onSaved={() => toast.success("Payout settings saved")}
        />
      </TabsContent>
      <TabsContent value="team">
        <TeamTabContent />
      </TabsContent>
      <TabsContent value="business" {...tab}>
        <BusinessProfileSection initial={settings.businessProfile} readOnly={readOnly} />
      </TabsContent>
      <TabsContent value="checkout" {...tab}>
        <CheckoutDefaults initial={settings.checkoutFieldDefaults} />
      </TabsContent>
      <TabsContent value="notifications" {...tab}>
        <Notifications settings={settings} readOnly={readOnly} />
      </TabsContent>
    </Tabs>
  );
}

function CheckoutDefaults({ initial }: { initial: Settings["checkoutFieldDefaults"] }) {
  const [fields, setFields] = useState(initial);
  const [saving, setSaving] = useState(false);
  const { save } = useSaveSettings();

  async function submit() {
    setSaving(true);
    try {
      await save({ checkoutFieldDefaults: fields });
      toast.success("Checkout defaults saved");
    } catch (err) {
      toast.error(errorMessage(err, "Could not save. Please try again."));
    } finally {
      setSaving(false);
    }
  }

  return (
    <FormSection
      title="Default Checkout Fields"
      description="Switched on for you when you create a new product. Your teammates have their own."
    >
      <div className="flex flex-col gap-3">
        {CHECKOUT_FIELDS.map(({ key, label }) => (
          <div key={key} className="flex items-center justify-between">
            <span className="text-sm">{label}</span>
            <Switch
              aria-label={label}
              checked={fields[key]}
              onCheckedChange={(on) => setFields((prev) => ({ ...prev, [key]: on }))}
            />
          </div>
        ))}
      </div>
      <FormActions>
        <Button onClick={submit} disabled={saving}>
          {saving ? "Saving…" : "Save"}
        </Button>
      </FormActions>
    </FormSection>
  );
}

function Notifications({ settings, readOnly }: { settings: Settings; readOnly: boolean }) {
  const [enabled, setEnabled] = useState(settings.notificationsEnabled);
  const [preferences, setPreferences] = useState({
    ...DEFAULT_NOTIFICATION_PREFERENCES,
    ...settings.notificationPreferences,
  });
  const [saving, setSaving] = useState(false);
  const { save } = useSaveSettings();

  /** Shows the switch in its new place at once, and puts it back when saving fails. */
  async function change(body: Record<string, unknown>, show: (undo: boolean) => void) {
    setSaving(true);
    show(false);
    try {
      await save(body);
      toast.success("Notification settings saved");
    } catch (err) {
      show(true);
      toast.error(errorMessage(err, "Could not save. Please try again."));
    } finally {
      setSaving(false);
    }
  }

  return (
    <FormSection
      title="Automatic Email Notifications"
      description="The mails Paylix sends to your customers and your team. Webhooks are sent either way, so you can send your own mails from them."
    >
      <div className="flex items-center justify-between gap-4 rounded-lg border border-border bg-surface-2 p-4">
        <div>
          <div className="text-sm font-medium">Send automatic emails</div>
          <div className="mt-1 text-xs leading-relaxed text-foreground-muted">
            When this is off, none of the mails below are sent.
          </div>
        </div>
        <Switch
          aria-label="Send automatic emails"
          checked={enabled}
          disabled={saving || readOnly}
          onCheckedChange={(on) =>
            change({ notificationsEnabled: on }, (undo) => setEnabled(undo ? !on : on))
          }
        />
      </div>

      <div className="flex flex-col gap-2">
        {NOTIFICATION_KINDS.map((kind) => (
          <div
            key={kind}
            className={`flex items-start justify-between gap-4 rounded-lg border border-border bg-surface-1 p-4 transition-opacity ${enabled ? "" : "opacity-50"}`}
          >
            <div className="min-w-0 flex-1">
              <div className="text-sm font-medium">{NOTIFICATION_LABELS[kind].label}</div>
              <div className="mt-1 text-xs leading-relaxed text-foreground-muted">
                {NOTIFICATION_LABELS[kind].description}
              </div>
            </div>
            <Switch
              aria-label={NOTIFICATION_LABELS[kind].label}
              checked={preferences[kind]}
              disabled={saving || readOnly || !enabled}
              onCheckedChange={(on) =>
                change({ notificationPreferences: { [kind]: on } }, (undo) =>
                  setPreferences((prev) => ({ ...prev, [kind]: undo ? !on : on })),
                )
              }
            />
          </div>
        ))}
      </div>
      {readOnly && (
        <p className="text-sm text-foreground-muted">Only an owner or admin can change this.</p>
      )}
    </FormSection>
  );
}
