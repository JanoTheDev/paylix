"use client";

import type { ColumnDef } from "@tanstack/react-table";
import { ArrowLeft } from "lucide-react";
import Link from "next/link";
import { useState } from "react";
import { toast } from "sonner";
import {
  col,
  DataTable,
  EmptyState,
  PageHeader,
  PageShell,
  Section,
} from "@/components/paykit";
import { PaymentDetailDrawer } from "@/components/payments/payment-detail-drawer";
import { useRefresh } from "@/components/refresh";
import { SubscriptionActionsMenu } from "@/components/subscriptions/subscription-actions-menu";
import { TrialActionButton } from "@/components/subscriptions/trial-action-button";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { formatDate } from "@/lib/format";
import { send } from "@/lib/send";
import { Field, FormDialog, ProductField, type ProductOption } from "../../form-dialog";
import { type InvoiceRow, InvoiceTable } from "../../invoices/invoices-view";
import PortalLinkButton from "../portal-link-button";
import { CustomerPrivacy } from "./customer-privacy";
import { CustomerProfile, type Profile } from "./customer-profile";

type PaymentRow = {
  id: string;
  amount: number;
  refundedCents: number;
  status: string;
  token: string;
  networkKey: string;
  txHash: string | null;
  createdAt: Date;
  productName: string;
};

type SubscriptionRow = {
  id: string;
  status: string;
  createdAt: Date;
  nextChargeDate: Date | null;
  trialEndsAt: Date | null;
  isGift: boolean;
  productName: string;
  pausedBy: string | null;
  cancelAtPeriodEnd: boolean;
  cancelScheduledBy: string | null;
};

const paymentColumns: ColumnDef<PaymentRow, unknown>[] = [
  col.date<PaymentRow>("createdAt", "Date"),
  col.text<PaymentRow>("productName", "Product"),
  col.amount<PaymentRow>("amount", "Amount", { withBadge: true, symbolKey: "token" }),
  col.amount<PaymentRow>("refundedCents", "Refunded"),
  col.status<PaymentRow>("status", "Status", "payment"),
  col.hash<PaymentRow>("txHash", "Transaction", { networkKeyField: "networkKey" }),
];

const LIVE = ["active", "past_due", "paused", "trialing"];

const subscriptionColumns = (canManage: boolean): ColumnDef<SubscriptionRow, unknown>[] => [
  {
    accessorKey: "productName",
    header: "Plan",
    cell: ({ row: { original: s } }) => (
      <span className="flex items-center gap-2">
        {s.productName}
        {s.isGift && <Badge variant="info">Gift</Badge>}
      </span>
    ),
  },
  col.status<SubscriptionRow>("status", "Status", "subscription"),
  col.date<SubscriptionRow>("createdAt", "Started"),
  {
    id: "next",
    header: "Next",
    cell: ({ row: { original: s } }) => {
      if (s.status === "trialing" && s.trialEndsAt) return `Trial ends ${formatDate(s.trialEndsAt)}`;
      if (!LIVE.includes(s.status) || !s.nextChargeDate) return "—";
      return `${s.isGift || s.cancelAtPeriodEnd ? "Ends" : "Charge on"} ${formatDate(s.nextChargeDate)}`;
    },
  },
  col.actions<SubscriptionRow>((row) => {
    if (row.status === "trialing" || row.status === "trial_conversion_failed") {
      return (
        <TrialActionButton
          subscriptionId={row.id}
          action={row.status === "trialing" ? "cancel" : "retry"}
          productName={row.productName}
          canManage={canManage}
        />
      );
    }
    if (row.status === "active" || row.status === "past_due" || row.status === "paused") {
      return (
        <SubscriptionActionsMenu
          subscriptionId={row.id}
          status={row.status}
          productName={row.productName}
          pausedBy={row.pausedBy}
          isGift={row.isGift}
          nextChargeDate={row.nextChargeDate}
          cancelAtPeriodEnd={row.cancelAtPeriodEnd}
          cancelScheduledBy={row.cancelScheduledBy}
          canManage={canManage}
        />
      );
    }
    return null;
  }),
];

interface Props {
  customer: Profile & {
    customerId: string;
    source: string;
    createdAt: Date;
    deletedAt: Date | null;
  };
  payments: PaymentRow[];
  subscriptions: SubscriptionRow[];
  invoices: InvoiceRow[];
  plans: ProductOption[];
  /** How many rows of each kind were asked for. */
  shown: number;
  canManage: boolean;
}

export default function CustomerDetailView({
  customer,
  payments,
  subscriptions,
  invoices,
  plans,
  shown,
  canManage,
}: Props) {
  const refresh = useRefresh();
  const [paymentId, setPaymentId] = useState<string | null>(null);
  const [giftOpen, setGiftOpen] = useState(false);
  const deleted = customer.deletedAt !== null;
  const name =
    [customer.firstName, customer.lastName].filter(Boolean).join(" ") ||
    customer.email ||
    customer.customerId;

  /** Says so when there may be more, and where. */
  const more = (rows: unknown[], href?: string) =>
    rows.length < shown ? undefined : href ? (
      <Link href={href} className="text-sm text-foreground-muted hover:text-foreground">
        Newest {shown}. See all
      </Link>
    ) : (
      <span className="text-sm text-foreground-muted">Newest {shown}</span>
    );
  const search = encodeURIComponent(customer.customerId);

  return (
    <PageShell>
      <div>
        <Button variant="ghost" size="sm" asChild>
          <Link href="/customers">
            <ArrowLeft size={16} />
            Back to customers
          </Link>
        </Button>
      </div>
      <PageHeader
        title={name}
        description={`ID ${customer.customerId}, ${customer.source === "manual" ? "added by you" : "known"} since ${formatDate(customer.createdAt)}`}
        action={!deleted && <PortalLinkButton customerUuid={customer.id} />}
      />

      {deleted ? (
        <Alert>
          <AlertDescription>
            This customer was deleted on {formatDate(customer.deletedAt as Date)}. Payments and
            invoices stay for your books.
          </AlertDescription>
        </Alert>
      ) : (
        <Section title="Profile">
          <CustomerProfile customer={customer} />
        </Section>
      )}

      <Section
        title="Subscriptions"
        action={
          more(subscriptions) ??
          (canManage && !deleted && plans.length > 0 && (
            <Button variant="outline" size="sm" onClick={() => setGiftOpen(true)}>
              Give a subscription
            </Button>
          ))
        }
      >
        <DataTable
          columns={subscriptionColumns(canManage)}
          data={subscriptions}
          emptyState={
            <EmptyState title="No subscriptions" description="This customer never had one." />
          }
        />
      </Section>

      <Section title="Payments" action={more(payments, `/payments?q=${search}`)}>
        <DataTable
          columns={paymentColumns}
          data={payments}
          onRowClick={(row) => setPaymentId(row.id)}
          emptyState={
            <EmptyState title="No payments" description="This customer has not paid you yet." />
          }
        />
      </Section>

      <Section title="Invoices" action={more(invoices)}>
        <InvoiceTable rows={invoices} emptyText="One is issued for every payment." />
      </Section>

      {canManage && (
        <CustomerPrivacy
          id={customer.id}
          deleted={deleted}
          charging={subscriptions
            .filter((s) => LIVE.includes(s.status) && !s.isGift)
            .map((s) => s.productName)}
        />
      )}

      <PaymentDetailDrawer paymentId={paymentId} onClose={() => setPaymentId(null)} />
      <FormDialog
        open={giftOpen}
        onOpenChange={setGiftOpen}
        title="Give a subscription"
        description="The customer pays nothing. Your webhooks hear of it like of any new subscription."
        submitLabel="Give"
        onSubmit={async (read) => {
          const until = read("until");
          await send("POST", "/api/subscriptions/gift", {
            productId: read("productId"),
            customerId: customer.id,
            ...(until ? { expiresAt: `${until}T23:59:59.999Z` } : {}),
          });
          toast.success("Subscription given");
          refresh();
        }}
      >
        <ProductField products={plans} />
        <Field label="Last day (optional, UTC)" name="until" type="date" hint="Empty: it never ends." />
      </FormDialog>
    </PageShell>
  );
}
