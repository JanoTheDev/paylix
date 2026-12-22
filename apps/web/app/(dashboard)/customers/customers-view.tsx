"use client";

import type { ColumnDef } from "@tanstack/react-table";
import { useState } from "react";
import { CreateCustomerSheet } from "@/components/customers/create-customer-sheet";
import {
  col,
  DataTable,
  EmptyState,
  ExportButton,
  PageHeader,
  PageShell,
  SearchField,
} from "@/components/paykit";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { FilterChips, LIST_RESETS } from "../list-filters";

type Row = {
  id: string;
  name: string;
  email: string | null;
  walletAddress: string | null;
  source: string;
  spentCents: number;
  paymentCount: number;
  lastPayment: Date | null;
  createdAt: Date;
  states: string[];
};

const GROUPS = [
  { value: "", label: "All" },
  { value: "subscribers", label: "Active subscribers" },
  { value: "one-time", label: "Paid, no subscription" },
  { value: "past-due", label: "Past due" },
  { value: "deleted", label: "Deleted" },
];

const columns: ColumnDef<Row, unknown>[] = [
  col.text<Row>("name", "Name"),
  col.text<Row>("email", "Email"),
  col.address<Row>("walletAddress", "Wallet"),
  col.amount<Row>("spentCents", "Paid"),
  col.text<Row>("paymentCount", "Payments", { align: "right" }),
  col.date<Row>("lastPayment", "Last payment"),
  {
    id: "marks",
    header: "Status",
    cell: ({ row: { original: r } }) => (
      <div className="flex gap-1">
        {r.states.includes("active") && <Badge variant="success">Subscriber</Badge>}
        {r.states.includes("trialing") && <Badge variant="info">Trial</Badge>}
        {r.states.includes("past_due") && <Badge variant="warning">Past due</Badge>}
        {r.source === "manual" && <Badge>Added by you</Badge>}
      </div>
    ),
  },
];

export default function CustomersView({
  rows,
  paging,
  filtered,
}: {
  rows: Row[];
  paging: { olderHref: string | null; newestHref: string | null };
  filtered: boolean;
}) {
  const [createOpen, setCreateOpen] = useState(false);
  return (
    <PageShell>
      <PageHeader
        title="Customers"
        description="Everyone who paid you or was added by hand. Paid is after refunds."
        action={
          <Button onClick={() => setCreateOpen(true)}>New customer</Button>
        }
      />
      <div className="flex flex-col gap-4">
        <SearchField label="Search name, email, wallet or ID" resets={LIST_RESETS} />
        <div className="flex flex-wrap items-center justify-between gap-3">
          <FilterChips name="group" label="Customers to show" options={GROUPS} />
          <div className="flex flex-wrap gap-2">
            <ExportButton href="/api/customers/export" label="Export all" />
            <ExportButton href="/api/subscriptions/export" label="Export subscriptions" />
          </div>
        </div>
        <DataTable
          columns={columns}
          data={rows}
          paging={paging}
          getRowHref={(row) => `/customers/${row.id}`}
          emptyState={
            filtered ? (
              <EmptyState
                title="No customers found"
                description="Nobody matches this search. Change or clear it."
              />
            ) : (
              <EmptyState
                title="No customers yet"
                description="Once someone pays you, they appear here. You can also add one by hand."
              />
            )
          }
        />
      </div>
      <CreateCustomerSheet open={createOpen} onOpenChange={setCreateOpen} />
    </PageShell>
  );
}
