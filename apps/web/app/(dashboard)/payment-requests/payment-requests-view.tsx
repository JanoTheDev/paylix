"use client";

import type { PaymentRequestLine } from "@paylix/db/schema";
import type { ColumnDef } from "@tanstack/react-table";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { toast } from "sonner";
import {
  type ActionItem,
  ActionMenu,
  col,
  ConfirmDialog,
  CopyIconButton,
  DataTable,
  EmptyState,
  ExportButton,
  PageHeader,
  PageShell,
  SearchField,
  StatusBadge,
} from "@/components/paykit";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { errorMessage } from "@/lib/error-message";
import { formatAmount, formatDate } from "@/lib/format";
import { send } from "@/lib/send";
import { FormDialog } from "../form-dialog";
import { FilterBar, FilterDays, FilterSelect, LIST_RESETS } from "../list-filters";
import { RequestFields, readRequest } from "./request-fields";

export interface Coin {
  networkKey: string;
  networkName: string;
  symbol: string;
  decimals: number;
}

export type RequestRow = {
  id: string;
  status: "open" | "paid" | "void";
  customerId: string | null;
  recipientName: string | null;
  recipientEmail: string | null;
  lines: PaymentRequestLine[];
  /** Base units of the token. */
  amount: string;
  decimals: number;
  taxRateBps: number | null;
  taxLabel: string | null;
  networkKey: string;
  tokenSymbol: string;
  note: string | null;
  dueAt: Date | null;
  remindersEnabled: boolean;
  sentAt: Date | null;
  createdAt: Date;
  overdue: boolean;
  /** Null when the server's secret was changed since. */
  url: string | null;
};

const STATUSES = [
  { value: "open", label: "Open" },
  { value: "overdue", label: "Overdue" },
  { value: "paid", label: "Paid" },
  { value: "void", label: "Void" },
];

const who = (row: RequestRow) =>
  row.recipientName ?? row.recipientEmail ?? row.customerId ?? "somebody";

async function copyLink(url: string) {
  try {
    await navigator.clipboard.writeText(url);
    toast.success("Link copied");
  } catch {
    toast.error("Your browser did not allow copying. Open the bill and copy its address.");
  }
}

export default function PaymentRequestsView({
  rows,
  paging,
  coins,
  canMail,
  filtered,
  exportHref,
}: {
  rows: RequestRow[];
  paging: { olderHref: string | null; newestHref: string | null };
  coins: Coin[];
  canMail: boolean;
  filtered: boolean;
  exportHref: string;
}) {
  const router = useRouter();
  const [createOpen, setCreateOpen] = useState(false);
  const [editing, setEditing] = useState<RequestRow | null>(null);
  const [voiding, setVoiding] = useState<RequestRow | null>(null);

  const mail = (row: RequestRow) =>
    void send("POST", `/api/payment-requests/${row.id}/send`).then(
      () => toast.success(`The bill is on its way to ${row.recipientEmail}`),
      (err) => toast.error(errorMessage(err, "Please try again.")),
    );

  function actions(row: RequestRow): ActionItem[] {
    const { url } = row;
    const items: ActionItem[] = [];
    if (url) {
      items.push({
        label: "Open the bill",
        onSelect: () => window.open(url, "_blank", "noopener"),
      });
      if (row.status === "open") {
        items.push({ label: "Copy link", onSelect: () => void copyLink(url) });
      }
    }
    if (row.status !== "open") return items;
    if (canMail && url && row.recipientEmail) {
      items.push({ label: row.sentAt ? "Mail it again" : "Mail it", onSelect: () => mail(row) });
    }
    items.push(
      { label: "Edit", onSelect: () => setEditing(row) },
      {
        label: "Withdraw",
        variant: "destructive",
        separatorBefore: true,
        onSelect: () => setVoiding(row),
      },
    );
    return items;
  }

  const columns: ColumnDef<RequestRow, unknown>[] = [
    col.date<RequestRow>("createdAt", "Created"),
    {
      id: "to",
      header: "To",
      cell: ({ row: { original: r } }) => (
        <div className="max-w-56">
          <div className="truncate">{who(r)}</div>
          {r.recipientName && (r.recipientEmail ?? r.customerId) && (
            <div className="truncate text-xs text-foreground-muted">
              {r.recipientEmail ?? r.customerId}
            </div>
          )}
        </div>
      ),
    },
    {
      id: "for",
      header: "For",
      cell: ({ row: { original: r } }) => (
        <div className="max-w-64 truncate">
          {r.lines[0]?.description}
          {r.lines.length > 1 && (
            <span className="text-foreground-muted"> and {r.lines.length - 1} more</span>
          )}
        </div>
      ),
    },
    {
      id: "amount",
      header: () => <div className="text-right">Amount</div>,
      cell: ({ row: { original: r } }) => (
        <div className="text-right font-mono tabular-nums">
          {formatAmount(r.amount, { decimals: r.decimals, symbol: r.tokenSymbol })}
        </div>
      ),
    },
    {
      id: "status",
      header: "Status",
      cell: ({ row: { original: r } }) =>
        r.overdue ? (
          <Badge variant="warning">Overdue</Badge>
        ) : (
          <StatusBadge kind="paymentRequest" status={r.status} />
        ),
    },
    col.date<RequestRow>("dueAt", "Due"),
    {
      id: "mailed",
      header: "Mailed",
      cell: ({ row: { original: r } }) => (
        <span className="text-foreground-muted">{r.sentAt ? formatDate(r.sentAt) : "No"}</span>
      ),
    },
    {
      id: "link",
      header: "Link",
      cell: ({ row: { original: r } }) =>
        r.url && r.status === "open" ? <CopyIconButton value={r.url} label="Copy link" /> : "—",
    },
    col.actions<RequestRow>((row) => {
      const items = actions(row);
      return items.length > 0 ? <ActionMenu items={items} /> : null;
    }),
  ];

  return (
    <PageShell>
      <PageHeader
        title="Payment requests"
        description="Bill one person for any amount, without making a product. Dates are UTC."
        action={
          <div className="flex flex-wrap gap-2">
            <ExportButton href={exportHref} />
            <Button onClick={() => setCreateOpen(true)} disabled={coins.length === 0}>
              New request
            </Button>
          </div>
        }
      />
      <FilterBar>
        <div className="min-w-60 flex-1">
          <SearchField label="Search name, email, customer or line" resets={LIST_RESETS} />
        </div>
        <FilterSelect name="status" label="Status" all="All requests" options={STATUSES} />
        <FilterDays />
      </FilterBar>
      <DataTable
        columns={columns}
        data={rows}
        paging={paging}
        emptyState={
          filtered ? (
            <EmptyState
              title="No requests found"
              description="Nothing matches this search. Change or clear the filters."
            />
          ) : (
            <EmptyState
              title="No payment requests yet"
              description={
                coins.length === 0
                  ? "This server cannot take payments in this mode yet."
                  : "Write a bill, send its link, and see here when it is paid."
              }
            />
          )
        }
      />

      <FormDialog
        open={createOpen}
        onOpenChange={setCreateOpen}
        title="New payment request"
        submitLabel="Create request"
        onSubmit={async (read) => {
          const coin = coins.find((c) => c.symbol === read("coin"));
          if (!coin) throw new Error("Pick a coin.");
          const customerId = read("customerId");
          const sendEmail = read("send") === "on";
          if (!customerId && !read("email")) {
            throw new Error("Give an email address or a customer ID.");
          }
          await send("POST", "/api/payment-requests", {
            ...readRequest(read, coin.decimals),
            customerId,
            networkKey: coin.networkKey,
            tokenSymbol: coin.symbol,
            sendEmail,
          });
          toast.success(
            sendEmail ? "Request created. The mail is on its way." : "Request created. Copy its link from the list.",
          );
          router.refresh();
        }}
      >
        <RequestFields coins={coins} canMail={canMail} />
      </FormDialog>
      <FormDialog
        open={editing !== null}
        onOpenChange={(open) => !open && setEditing(null)}
        title="Edit payment request"
        description="The link stays the same. A checkout that is open now ends when the lines or the tax change."
        submitLabel="Save"
        onSubmit={async (read) => {
          if (!editing) return;
          const body = readRequest(read, editing.decimals, editing.dueAt);
          await send(
            "PATCH",
            `/api/payment-requests/${editing.id}`,
            // An emptied field is null; left out would mean "as it was".
            Object.fromEntries(
              Object.entries(body).map(([name, value]) => [name, value ?? null]),
            ),
          );
          router.refresh();
        }}
      >
        {editing && <RequestFields row={editing} coins={coins} canMail={canMail} />}
      </FormDialog>
      <ConfirmDialog
        open={voiding !== null}
        onOpenChange={(open) => !open && setVoiding(null)}
        title={`Withdraw the bill for ${voiding ? who(voiding) : "them"}?`}
        description="Its link will say that there is nothing to pay. This cannot be undone."
        confirmLabel="Withdraw"
        variant="destructive"
        onConfirm={async () => {
          await send("POST", `/api/payment-requests/${voiding?.id}/void`);
          router.refresh();
        }}
      />
    </PageShell>
  );
}
