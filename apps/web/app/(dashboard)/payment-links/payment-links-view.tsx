"use client";

import type { ColumnDef } from "@tanstack/react-table";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { toast } from "sonner";
import {
  ActionMenu,
  col,
  ConfirmDialog,
  CopyIconButton,
  DataTable,
  EmptyState,
  PageHeader,
  PageShell,
  SearchField,
} from "@/components/paykit";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { errorMessage } from "@/lib/error-message";
import { send } from "@/lib/send";
import { Field, FormDialog, ProductField, type ProductOption } from "../form-dialog";
import { LIST_RESETS } from "../list-filters";

type Row = {
  id: string;
  name: string;
  productName: string;
  networkKey: string | null;
  tokenSymbol: string | null;
  isActive: boolean;
  maxRedemptions: number | null;
  paid: number;
  createdAt: Date;
  url: string;
};

const count = (n: number) => n.toLocaleString("en-US");

export default function PaymentLinksView({
  rows,
  paging,
  products,
  searched,
}: {
  rows: Row[];
  paging: { olderHref: string | null; newestHref: string | null };
  products: ProductOption[];
  searched: boolean;
}) {
  const router = useRouter();
  const [createOpen, setCreateOpen] = useState(false);
  const [editing, setEditing] = useState<Row | null>(null);
  const [archiving, setArchiving] = useState<Row | null>(null);

  const columns: ColumnDef<Row, unknown>[] = [
    col.text<Row>("name", "Name"),
    col.text<Row>("productName", "Product"),
    {
      id: "currency",
      header: "Currency",
      cell: ({ row: { original: l } }) =>
        l.networkKey && l.tokenSymbol ? `${l.tokenSymbol} on ${l.networkKey}` : "Buyer picks",
    },
    {
      accessorKey: "paid",
      header: "Payments",
      cell: ({ row: { original: l } }) =>
        l.maxRedemptions === null ? count(l.paid) : `${count(l.paid)} of ${count(l.maxRedemptions)}`,
    },
    {
      accessorKey: "url",
      header: "Link",
      enableSorting: false,
      cell: ({ row }) => (
        <div className="flex items-center gap-1">
          <span className="max-w-56 truncate font-mono text-xs" title={row.original.url}>
            {row.original.url}
          </span>
          <CopyIconButton value={row.original.url} label="Copy link" />
        </div>
      ),
    },
    {
      accessorKey: "isActive",
      header: "Status",
      cell: ({ row: { original: l } }) =>
        !l.isActive ? (
          <Badge variant="warning">Archived</Badge>
        ) : l.maxRedemptions !== null && l.paid >= l.maxRedemptions ? (
          <Badge variant="warning">Used up</Badge>
        ) : (
          <Badge variant="success">Active</Badge>
        ),
    },
    col.date<Row>("createdAt", "Created"),
    col.actions<Row>((row) => (
      <ActionMenu
        items={[
          { label: "Edit", onSelect: () => setEditing(row) },
          row.isActive
            ? {
                label: "Archive",
                variant: "destructive",
                separatorBefore: true,
                onSelect: () => setArchiving(row),
              }
            : {
                label: "Make active again",
                onSelect: () =>
                  void send("PATCH", `/api/payment-links/${row.id}`, { isActive: true }).then(
                    () => router.refresh(),
                    (err) => toast.error(errorMessage(err, "Please try again.")),
                  ),
              },
        ]}
      />
    )),
  ];

  const fields = (row?: Row) => (
    <>
      <Field
        label="Name"
        name="name"
        required
        maxLength={100}
        defaultValue={row?.name}
        placeholder="Link in my profile"
        hint="Only you see it."
      />
      {!row && <ProductField products={products} />}
      <Field
        label="Most payments (optional)"
        name="max"
        type="number"
        min={1}
        max={2_147_483_647}
        step={1}
        defaultValue={row?.maxRedemptions ?? undefined}
        placeholder="No limit"
        hint="Payments count, visits do not."
      />
    </>
  );

  return (
    <PageShell>
      <PageHeader
        title="Payment links"
        description="One link that any number of people can pay through. Every visitor gets a checkout of their own."
        action={<Button onClick={() => setCreateOpen(true)}>New link</Button>}
      />
      <SearchField label="Search links and products" resets={LIST_RESETS} />
      <DataTable
        columns={columns}
        data={rows}
        paging={paging}
        emptyState={
          searched ? (
            <EmptyState title="No links found" description="No link or product has this name." />
          ) : (
            <EmptyState
              title="No payment links yet"
              description="Make a link once and share it as often as you like."
            />
          )
        }
      />

      <FormDialog
        open={createOpen}
        onOpenChange={setCreateOpen}
        title="New payment link"
        submitLabel="Create link"
        onSubmit={async (read) => {
          const max = read("max");
          await send("POST", "/api/payment-links", {
            name: read("name"),
            productId: read("productId"),
            ...(max ? { maxRedemptions: Number(max) } : {}),
          });
          toast.success("Payment link created");
          router.refresh();
        }}
      >
        {fields()}
      </FormDialog>
      <FormDialog
        open={editing !== null}
        onOpenChange={(open) => !open && setEditing(null)}
        title="Edit payment link"
        submitLabel="Save"
        onSubmit={async (read) => {
          const max = read("max");
          await send("PATCH", `/api/payment-links/${editing?.id}`, {
            name: read("name"),
            maxRedemptions: max ? Number(max) : null,
          });
          router.refresh();
        }}
      >
        {editing && fields(editing)}
      </FormDialog>
      <ConfirmDialog
        open={archiving !== null}
        onOpenChange={(open) => !open && setArchiving(null)}
        title={`Archive ${archiving?.name ?? "this link"}?`}
        description="Visitors will see that the link is no longer available. Checkouts already open can still be paid."
        confirmLabel="Archive"
        variant="destructive"
        onConfirm={async () => {
          await send("DELETE", `/api/payment-links/${archiving?.id}`);
          router.refresh();
        }}
      />
    </PageShell>
  );
}
