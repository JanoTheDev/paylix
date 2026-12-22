"use client";

import type { ColumnDef } from "@tanstack/react-table";
import Link from "next/link";
import { col, DataTable, EmptyState, PageHeader, PageShell } from "@/components/paykit";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";

type Row = {
  id: string;
  event: string;
  networkKey: string | null;
  txHash: string;
  status: string;
  createdAt: Date;
};

const columns: ColumnDef<Row, unknown>[] = [
  col.dateTime<Row>("createdAt", "Seen"),
  {
    accessorKey: "event",
    header: "What",
    // "SubscriptionPaymentReceived" as "Subscription payment received".
    cell: ({ row }) => {
      const words = row.original.event.replace(/([a-z])([A-Z])/g, "$1 $2").toLowerCase();
      return words.charAt(0).toUpperCase() + words.slice(1);
    },
  },
  col.text<Row>("networkKey", "Network"),
  col.hash<Row>("txHash", "Transaction", { networkKeyField: "networkKey" }),
  {
    accessorKey: "status",
    header: "Status",
    cell: ({ row }) =>
      row.original.status === "pending" ? (
        <Badge variant="info">Still trying</Badge>
      ) : (
        <Badge variant="warning">Not matched</Badge>
      ),
  },
];

export default function UnmatchedView({
  rows,
  paging,
}: {
  rows: Row[];
  paging: { olderHref: string | null; newestHref: string | null };
}) {
  return (
    <PageShell>
      <PageHeader
        title="What did not match"
        description="Transfers to your wallet that fit no checkout or subscription here, so they are not in your payments. Paylix keeps trying for a while. For a row that stays, look up the transaction and settle it with the customer."
        action={
          <Button variant="outline" size="sm" asChild>
            <Link href="/payments">Back to payments</Link>
          </Button>
        }
      />
      <DataTable
        columns={columns}
        data={rows}
        paging={paging}
        emptyState={
          <EmptyState title="Everything matched" description="No transfer is waiting here." />
        }
      />
    </PageShell>
  );
}
