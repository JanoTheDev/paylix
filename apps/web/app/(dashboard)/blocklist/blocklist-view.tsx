"use client";

import type { ColumnDef } from "@tanstack/react-table";
import { useRouter } from "next/navigation";
import { useState } from "react";
import {
  ActionMenu,
  col,
  ConfirmDialog,
  DataTable,
  EmptyState,
  PageHeader,
  PageShell,
  SearchField,
} from "@/components/paykit";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { send } from "@/lib/send";
import { Field, FormDialog, SELECT_CLASS } from "../form-dialog";
import { LIST_RESETS } from "../list-filters";

type Row = {
  id: string;
  type: "wallet" | "email" | "country";
  value: string;
  reason: string | null;
  createdAt: Date;
};

const TYPES = {
  wallet: { label: "Wallet", placeholder: "0x…", hint: "A wallet address." },
  email: {
    label: "Email",
    placeholder: "name@example.com",
    hint: "An address, or only a domain such as example.com.",
  },
  country: { label: "Country", placeholder: "US", hint: "The two letters of the country." },
};

export default function BlocklistView({
  rows,
  paging,
  searched,
  canManage,
}: {
  rows: Row[];
  paging: { olderHref: string | null; newestHref: string | null };
  searched: boolean;
  canManage: boolean;
}) {
  const router = useRouter();
  const [addOpen, setAddOpen] = useState(false);
  const [type, setType] = useState<Row["type"]>("wallet");
  const [removing, setRemoving] = useState<Row | null>(null);

  const columns: ColumnDef<Row, unknown>[] = [
    {
      accessorKey: "type",
      header: "Type",
      cell: ({ row }) => <Badge>{TYPES[row.original.type].label}</Badge>,
    },
    col.mono<Row>("value", "Value"),
    col.text<Row>("reason", "Reason"),
    col.date<Row>("createdAt", "Added"),
  ];
  if (canManage) {
    columns.push(
      col.actions<Row>((row) => (
        <ActionMenu
          items={[{ label: "Remove", variant: "destructive", onSelect: () => setRemoving(row) }]}
        />
      )),
    );
  }

  return (
    <PageShell>
      <PageHeader
        title="Blocklist"
        description="Wallets, email addresses and countries that cannot pay you. They are refused before anything is sent to the network."
        action={canManage && <Button onClick={() => setAddOpen(true)}>Block someone</Button>}
      />
      <SearchField label="Search the blocklist" resets={LIST_RESETS} />
      <DataTable
        columns={columns}
        data={rows}
        paging={paging}
        emptyState={
          searched ? (
            <EmptyState title="Nothing found" description="No entry contains this text." />
          ) : (
            <EmptyState
              title="Nobody is blocked"
              description={
                canManage
                  ? "Block a wallet, an email address or a country."
                  : "An owner or admin of the team can block somebody."
              }
            />
          )
        }
      />
      <FormDialog
        open={addOpen}
        onOpenChange={setAddOpen}
        title="Block someone"
        submitLabel="Block"
        onSubmit={async (read) => {
          await send("POST", "/api/blocklist", {
            type,
            value: read("value"),
            reason: read("reason"),
          });
          router.refresh();
        }}
      >
        <Field label="Type">
          {(id) => (
            <select
              id={id}
              value={type}
              onChange={(e) => setType(e.target.value as Row["type"])}
              className={SELECT_CLASS}
            >
              {Object.entries(TYPES).map(([value, { label }]) => (
                <option key={value} value={value}>
                  {label}
                </option>
              ))}
            </select>
          )}
        </Field>
        <Field
          key={type}
          label={TYPES[type].label}
          name="value"
          required
          maxLength={type === "country" ? 2 : 256}
          placeholder={TYPES[type].placeholder}
          hint={TYPES[type].hint}
        />
        <Field label="Reason (optional)" name="reason" maxLength={200} hint="Only your team sees it." />
      </FormDialog>
      <ConfirmDialog
        open={removing !== null}
        onOpenChange={(open) => !open && setRemoving(null)}
        title="Remove from the blocklist?"
        description={`${removing?.value ?? ""} can pay you again.`}
        confirmLabel="Remove"
        variant="destructive"
        onConfirm={async () => {
          await send("DELETE", `/api/blocklist/${removing?.id}`);
          router.refresh();
        }}
      />
    </PageShell>
  );
}
