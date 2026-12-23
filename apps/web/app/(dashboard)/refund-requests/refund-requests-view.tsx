"use client";

import type { ColumnDef } from "@tanstack/react-table";
import { useRouter } from "next/navigation";
import { useState } from "react";
import {
  ActionMenu,
  col,
  DataTable,
  EmptyState,
  PageHeader,
  PageShell,
} from "@/components/paykit";
import { PaymentDetailDrawer } from "@/components/payments/payment-detail-drawer";
import { useRefresh } from "@/components/refresh";
import { Badge } from "@/components/ui/badge";
import { formatAmount } from "@/lib/format";
import { send } from "@/lib/send";
import { Field, FormDialog } from "../form-dialog";
import { FilterChips } from "../list-filters";

type Row = {
  id: string;
  paymentId: string;
  amount: number;
  reason: string | null;
  merchantReason: string | null;
  status: "pending" | "approved" | "declined" | "expired";
  createdAt: Date;
  token: string;
  productName: string;
  customerEmail: string | null;
  customerWallet: string | null;
};

const STATUS = {
  pending: { label: "Waiting for you", variant: "info" },
  approved: { label: "Refunded", variant: "success" },
  declined: { label: "Declined", variant: "warning" },
  expired: { label: "Expired", variant: "warning" },
} as const;

export default function RefundRequestsView({
  rows,
  paging,
  filtered,
  canDecide,
}: {
  rows: Row[];
  paging: { olderHref: string | null; newestHref: string | null };
  filtered: boolean;
  canDecide: boolean;
}) {
  const router = useRouter();
  const refresh = useRefresh();
  const [declining, setDeclining] = useState<Row | null>(null);
  const [paymentId, setPaymentId] = useState<string | null>(null);

  const columns: ColumnDef<Row, unknown>[] = [
    col.date<Row>("createdAt", "Requested"),
    col.text<Row>("productName", "Product"),
    col.customer<Row>({ emailKey: "customerEmail", walletKey: "customerWallet" }),
    col.amount<Row>("amount", "Amount", { withBadge: true, symbolKey: "token" }),
    {
      accessorKey: "reason",
      header: "Reason",
      enableSorting: false,
      cell: ({ row: { original: r } }) => (
        <div className="max-w-72 whitespace-normal break-words">
          {r.reason ?? "—"}
          {r.merchantReason && (
            <p className="text-xs text-foreground-muted">You: {r.merchantReason}</p>
          )}
        </div>
      ),
    },
    {
      accessorKey: "status",
      header: "Status",
      cell: ({ row }) => {
        const { label, variant } = STATUS[row.original.status];
        return <Badge variant={variant}>{label}</Badge>;
      },
    },
    col.actions<Row>((row) => (
      <ActionMenu
        items={[
          { label: "View payment", onSelect: () => setPaymentId(row.paymentId) },
          ...(canDecide && row.status === "pending"
            ? [
                {
                  label: "Refund",
                  onSelect: () =>
                    router.push(`/payments/${row.paymentId}/refund?request=${row.id}`),
                },
                {
                  label: "Decline",
                  variant: "destructive" as const,
                  separatorBefore: true,
                  onSelect: () => setDeclining(row),
                },
              ]
            : []),
        ]}
      />
    )),
  ];

  return (
    <PageShell>
      <PageHeader
        title="Refund requests"
        description="What customers asked for in their portal. You send the money back from your own wallet, or decline."
      />
      <FilterChips
        name="status"
        label="Status"
        options={[
          { value: "", label: "All" },
          ...Object.entries(STATUS).map(([value, { label }]) => ({ value, label })),
        ]}
      />
      <DataTable
        columns={columns}
        data={rows}
        paging={paging}
        emptyState={
          <EmptyState
            title="No refund requests"
            description={
              filtered
                ? "None has this status."
                : "When a customer asks for a refund in the portal, you see it here."
            }
          />
        }
      />
      <FormDialog
        open={declining !== null}
        onOpenChange={(open) => !open && setDeclining(null)}
        title="Decline this request?"
        description={
          declining
            ? `The customer keeps the purchase and gets no refund of ${formatAmount(declining.amount)}.`
            : undefined
        }
        submitLabel="Decline"
        destructive
        onSubmit={async (read) => {
          await send("POST", `/api/refund-requests/${declining?.id}/decline`, {
            reason: read("reason"),
          });
          refresh();
        }}
      >
        <Field
          label="Reason (optional)"
          name="reason"
          maxLength={500}
          hint="The customer sees it in the portal."
        />
      </FormDialog>
      <PaymentDetailDrawer paymentId={paymentId} onClose={() => setPaymentId(null)} />
    </PageShell>
  );
}
