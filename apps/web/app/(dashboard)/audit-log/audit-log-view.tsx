"use client";

import type { ColumnDef } from "@tanstack/react-table";
import { useState } from "react";
import {
  col,
  DataTable,
  DetailDrawer,
  EmptyState,
  KeyValueList,
  PageHeader,
  PageShell,
  SearchField,
} from "@/components/paykit";
import { formatDateTime } from "@/lib/format";
import { FilterBar, FilterChips, FilterDays, FilterSelect, LIST_RESETS } from "../list-filters";

type Row = {
  id: string;
  userId: string | null;
  userName: string | null;
  userEmail: string | null;
  action: string;
  resourceType: string;
  resourceId: string | null;
  details: Record<string, unknown> | null;
  ipAddress: string | null;
  createdAt: Date;
  apiKeyName: string | null;
};

/** "api_key.revoked" as "API key revoked". Every action is named this way. */
function words(name: string) {
  const text = name.replace(/[._]/g, " ").replace(/^api /, "API ");
  return text[0].toUpperCase() + text.slice(1);
}

function actor(row: Row) {
  if (row.apiKeyName) return `API key "${row.apiKeyName}"`;
  if (row.details?.apiKeyId) return "A deleted API key";
  return row.userName ?? row.userEmail ?? (row.userId ? "A deleted account" : "Paylix");
}

function subject(row: Row) {
  const name = row.details?.name ?? row.details?.code ?? row.details?.url;
  return typeof name === "string" ? name : row.resourceId;
}

const columns: ColumnDef<Row, unknown>[] = [
  col.dateTime<Row>("createdAt", "When"),
  {
    accessorKey: "action",
    header: "What",
    cell: ({ row }) => <span className="font-medium">{words(row.original.action)}</span>,
  },
  { id: "who", accessorFn: actor, header: "Who", cell: ({ row }) => actor(row.original) },
  {
    id: "subject",
    header: "On",
    cell: ({ row }) => (
      <span className="block max-w-64 truncate text-foreground-muted">
        {subject(row.original) ?? "—"}
      </span>
    ),
  },
];

const ABOUT = [
  { value: "", label: "All" },
  { value: "payment", label: "Payments" },
  { value: "subscription", label: "Subscriptions" },
  { value: "customer", label: "Customers" },
  { value: "product", label: "Products" },
  { value: "refund_request", label: "Refund requests" },
  { value: "coupon", label: "Coupons" },
  { value: "payment_link", label: "Payment links" },
  { value: "payment_request", label: "Payment requests" },
  { value: "blocklist_entry", label: "Blocklist" },
  { value: "api_key", label: "API keys" },
  { value: "webhook", label: "Webhooks" },
  { value: "team", label: "Team" },
  { value: "user", label: "Accounts" },
  { value: "settings", label: "Settings" },
];

export default function AuditLogView({
  rows,
  paging,
  actions,
  filtered,
}: {
  rows: Row[];
  paging: { olderHref: string | null; newestHref: string | null };
  actions: string[];
  filtered: boolean;
}) {
  const [shown, setShown] = useState<Row | null>(null);
  return (
    <PageShell>
      <PageHeader
        title="Audit log"
        description="Who changed what in this team, and when. Dates are UTC."
      />
      <div className="flex flex-col gap-4">
        <FilterChips name="about" label="What it is about" options={ABOUT} />
        <FilterBar>
          <div className="min-w-60 flex-1">
            <SearchField label="Search person, ID or details" resets={LIST_RESETS} />
          </div>
          <FilterSelect
            name="action"
            label="Action"
            all="All actions"
            options={actions.map((value) => ({ value, label: words(value) }))}
          />
          <FilterDays />
        </FilterBar>
        <DataTable
          columns={columns}
          data={rows}
          paging={paging}
          onRowClick={setShown}
          emptyState={
            filtered ? (
              <EmptyState title="Nothing found" description="No entry matches these filters." />
            ) : (
              <EmptyState
                title="No entries yet"
                description="Changes to keys, products, payments and the team appear here."
              />
            )
          }
        />
      </div>
      <DetailDrawer
        open={shown !== null}
        onOpenChange={(open) => !open && setShown(null)}
        title={shown ? words(shown.action) : ""}
        description={shown ? `${formatDateTime(shown.createdAt)} by ${actor(shown)}` : undefined}
      >
        {shown && (
          <div className="flex flex-col gap-6">
            <KeyValueList
              items={[
                { label: "Action", value: shown.action, mono: true },
                { label: "About", value: words(shown.resourceType) },
                { label: "ID", value: shown.resourceId ?? "—", mono: true },
                { label: "Email", value: shown.userEmail ?? "—" },
                { label: "IP address", value: shown.ipAddress ?? "—", mono: true },
              ]}
            />
            {Object.keys(shown.details ?? {}).length > 0 && (
              <pre className="overflow-x-auto rounded-md border border-border bg-surface-2 p-3 font-mono text-xs">
                {JSON.stringify(shown.details, null, 2)}
              </pre>
            )}
          </div>
        )}
      </DetailDrawer>
    </PageShell>
  );
}
