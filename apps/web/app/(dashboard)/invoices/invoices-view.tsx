"use client";

import type { ColumnDef } from "@tanstack/react-table";
import { toast } from "sonner";
import {
  ActionMenu,
  col,
  DataTable,
  EmptyState,
  ExportButton,
  PageHeader,
  PageShell,
  SearchField,
} from "@/components/paykit";
import { useRefresh } from "@/components/refresh";
import { Badge } from "@/components/ui/badge";
import { errorMessage } from "@/lib/error-message";
import { send } from "@/lib/send";
import { FilterBar, FilterDays, LIST_RESETS } from "../list-filters";

export type InvoiceRow = {
  id: string;
  number: string;
  customerName: string | null;
  customerEmail: string | null;
  taxCents: number;
  totalCents: number;
  currency: string;
  issuedAt: Date;
  emailStatus: "pending" | "sent" | "failed" | "skipped";
  hostedToken: string;
};

const EMAIL = {
  sent: { label: "Sent", variant: "success" },
  pending: { label: "Waiting", variant: "info" },
  skipped: { label: "Not sent", variant: "warning" },
  failed: { label: "Failed", variant: "destructive" },
} as const;

/** Also shown on the page of a customer. */
export function InvoiceTable({
  rows,
  paging,
  emptyText,
}: {
  rows: InvoiceRow[];
  paging?: { olderHref: string | null; newestHref: string | null };
  emptyText: string;
}) {
  const refresh = useRefresh();

  async function resend(row: InvoiceRow) {
    try {
      // It answers 200 also when the mail could not be sent.
      const sent = await send<{ ok: boolean; error?: string }>("POST", `/api/invoices/${row.id}/resend`);
      if (sent.ok) toast.success(`Sent to ${row.customerEmail}`);
      else toast.error(sent.error ?? "The mail could not be sent. Try again later.");
      refresh();
    } catch (err) {
      toast.error(errorMessage(err, "The mail could not be sent. Try again later."));
    }
  }

  const open = (path: string) => window.open(path, "_blank", "noopener");
  const columns: ColumnDef<InvoiceRow, unknown>[] = [
    col.mono<InvoiceRow>("number", "Number"),
    col.date<InvoiceRow>("issuedAt", "Issued"),
    {
      id: "customer",
      accessorFn: (row) => row.customerName ?? row.customerEmail,
      header: "Customer",
      cell: ({ row: { original: r } }) => r.customerName ?? r.customerEmail ?? "—",
    },
    col.amount<InvoiceRow>("taxCents", "Tax"),
    col.amount<InvoiceRow>("totalCents", "Total", { withBadge: true, symbolKey: "currency" }),
    {
      accessorKey: "emailStatus",
      header: "Email",
      cell: ({ row }) => {
        const { label, variant } = EMAIL[row.original.emailStatus];
        return <Badge variant={variant}>{label}</Badge>;
      },
    },
    col.actions<InvoiceRow>((row) => (
      <ActionMenu
        items={[
          { label: "Invoice (PDF)", onSelect: () => open(`/i/${row.hostedToken}/pdf`) },
          { label: "Receipt (PDF)", onSelect: () => open(`/i/${row.hostedToken}/receipt`) },
          {
            label: "Send by email again",
            disabled: !row.customerEmail,
            onSelect: () => void resend(row),
          },
        ]}
      />
    )),
  ];
  return (
    <DataTable
      columns={columns}
      data={rows}
      paging={paging}
      getRowHref={(row) => `/invoices/${row.id}`}
      emptyState={<EmptyState title="No invoices" description={emptyText} />}
    />
  );
}

export default function InvoicesView({
  rows,
  paging,
  filtered,
  exportHref,
}: {
  rows: InvoiceRow[];
  paging: { olderHref: string | null; newestHref: string | null };
  filtered: boolean;
  exportHref: string;
}) {
  return (
    <PageShell>
      <PageHeader
        title="Invoices"
        description="One is issued for every payment. Dates are UTC."
        action={<ExportButton href={exportHref} />}
      />
      <div className="flex flex-col gap-4">
        <FilterBar>
          <div className="min-w-60 flex-1">
            <SearchField label="Search number or customer" resets={LIST_RESETS} />
          </div>
          <FilterDays />
        </FilterBar>
        <InvoiceTable
          rows={rows}
          paging={paging}
          emptyText={
            filtered
              ? "Nothing matches this search."
              : "The first one appears here after the first payment."
          }
        />
      </div>
    </PageShell>
  );
}
