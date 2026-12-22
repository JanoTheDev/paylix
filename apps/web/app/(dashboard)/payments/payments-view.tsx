"use client";

import type { ColumnDef } from "@tanstack/react-table";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState } from "react";
import {
  FilterBar,
  FilterDays,
  FilterSelect,
  LIST_RESETS,
} from "@/app/(dashboard)/list-filters";
import {
  type ActionItem,
  ActionMenu,
  Amount,
  col,
  DataTable,
  EmptyState,
  ExportButton,
  PageHeader,
  PageShell,
  SearchField,
} from "@/components/paykit";
import { PaymentDetailDrawer } from "@/components/payments/payment-detail-drawer";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";

export type PaymentRow = {
  id: string;
  amount: number;
  fee: number;
  status: string;
  token: string;
  networkKey: string;
  txHash: string | null;
  createdAt: Date;
  productName: string;
  productType: string;
  customerEmail: string | null;
  customerWallet: string | null;
  invoiceHostedToken: string | null;
  refundedCents: number;
};

function refundState(r: PaymentRow): "none" | "partial" | "full" {
  if (r.refundedCents <= 0) return "none";
  return r.refundedCents >= r.amount ? "full" : "partial";
}

const STATUSES = [
  { value: "confirmed", label: "Confirmed" },
  { value: "pending", label: "Pending" },
  { value: "refunded", label: "Refunded" },
];

interface PaymentsViewProps {
  rows: PaymentRow[];
  paging: { olderHref: string | null; newestHref: string | null };
  /** On-chain payments that belong to nothing this team knows. */
  unmatched: number;
  filtered: boolean;
  exportHref: string;
  canRefund: boolean;
}

export default function PaymentsView({
  rows,
  paging,
  unmatched,
  filtered,
  exportHref,
  canRefund,
}: PaymentsViewProps) {
  const router = useRouter();
  const [detailId, setDetailId] = useState<string | null>(null);

  const amountWithType: ColumnDef<PaymentRow, unknown> = {
    accessorKey: "amount",
    header: () => <div className="text-right">Amount</div>,
    cell: ({ row }) => {
      const r = row.original;
      const state = refundState(r);
      return (
        <div className="flex items-center justify-end gap-2">
          {state === "full" && <Badge variant="warning">Refunded</Badge>}
          {state === "partial" && (
            <Badge variant="warning">Partial refund</Badge>
          )}
          {r.productType === "subscription" && (
            <Badge variant="info" className="font-normal">
              Subscription
            </Badge>
          )}
          <Amount cents={r.amount} withBadge symbol={r.token} align="right" />
        </div>
      );
    },
  };

  const columns: ColumnDef<PaymentRow, unknown>[] = [
    col.date<PaymentRow>("createdAt", "Date"),
    col.text<PaymentRow>("productName", "Product"),
    col.customer<PaymentRow>({ emailKey: "customerEmail", walletKey: "customerWallet" }),
    amountWithType,
    col.amount<PaymentRow>("fee", "Fee"),
    col.status<PaymentRow>("status", "Status", "payment"),
    col.hash<PaymentRow>("txHash", "Transaction", { networkKeyField: "networkKey" }),
    col.actions<PaymentRow>((row) => {
      const state = refundState(row);
      const items: ActionItem[] = [
        { label: "View details", onSelect: () => setDetailId(row.id) },
      ];
      if (row.invoiceHostedToken) {
        items.push({
          label: "Invoice",
          onSelect: () => window.open(`/i/${row.invoiceHostedToken}/pdf`, "_blank", "noopener"),
        });
      }
      if (canRefund && row.status === "confirmed" && row.refundedCents < row.amount) {
        items.push({
          label: state === "partial" ? "Refund the rest" : "Refund",
          onSelect: () => router.push(`/payments/${row.id}/refund`),
        });
      }
      return <ActionMenu items={items} />;
    }),
  ];

  return (
    <PageShell>
      <PageHeader
        title="Payments"
        description="All payments received by your account, including subscription charges. Dates are UTC. The CSV holds the confirmed payments of this list and their refunds, each on the day it was recorded."
        action={<ExportButton href={exportHref} label="Accounting CSV" />}
      />
      {unmatched > 0 && (
        <Alert>
          <AlertDescription>
            {unmatched === 1
              ? "One transfer on the network could not be matched to a checkout."
              : `${unmatched.toLocaleString("en-US")} transfers on the network could not be matched to a checkout.`}{" "}
            <Link href="/payments/unmatched" className="font-medium text-foreground underline">
              See what did not match
            </Link>
          </AlertDescription>
        </Alert>
      )}
      <div className="flex flex-col gap-4">
        <FilterBar>
          <div className="min-w-60 flex-1">
            <SearchField
              label="Search customer, product, invoice or transaction"
              resets={LIST_RESETS}
            />
          </div>
          <FilterSelect name="status" label="Status" all="All payments" options={STATUSES} />
          <FilterDays />
        </FilterBar>
        <DataTable
          columns={columns}
          data={rows}
          paging={paging}
          onRowClick={(row) => setDetailId(row.id)}
          emptyState={
            filtered ? (
              <EmptyState
                title="No payments found"
                description="Nothing matches this search. Change or clear the filters."
              />
            ) : (
              <EmptyState
                title="No payments yet"
                description="Once a customer pays through a checkout link or subscription, you'll see it here."
              />
            )
          }
        />
      </div>

      <PaymentDetailDrawer paymentId={detailId} onClose={() => setDetailId(null)} />
    </PageShell>
  );
}
