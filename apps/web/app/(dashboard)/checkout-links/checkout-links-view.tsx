"use client";

import type { ColumnDef } from "@tanstack/react-table";
import { useState } from "react";
import {
  col,
  CopyableField,
  CopyIconButton,
  DataTable,
  EmptyState,
  PageHeader,
  PageShell,
  SearchField,
} from "@/components/paykit";
import { useRefresh } from "@/components/refresh";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { send } from "@/lib/send";
import { Field, FormDialog, ProductField, type ProductOption } from "../form-dialog";
import { LIST_RESETS } from "../list-filters";

type Row = {
  id: string;
  productName: string;
  customerId: string | null;
  createdAt: Date;
  expiresAt: Date;
  status: string;
  amount: string | null;
  url: string;
};

const OVER = ["completed", "expired"];

const columns: ColumnDef<Row, unknown>[] = [
  col.text<Row>("productName", "Product"),
  col.status<Row>("status", "Status", "checkout"),
  col.mono<Row>("customerId", "Customer ID"),
  {
    accessorKey: "amount",
    header: () => <div className="text-right">Amount</div>,
    enableSorting: false,
    cell: ({ row }) => (
      <div className="text-right font-mono tabular-nums">{row.original.amount ?? "—"}</div>
    ),
  },
  col.dateTime<Row>("createdAt", "Created"),
  col.dateTime<Row>("expiresAt", "Expires"),
  col.actions<Row>((row) =>
    OVER.includes(row.status) ? null : <CopyIconButton value={row.url} label="Copy link" />,
  ),
];

export default function CheckoutLinksView({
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
  const refresh = useRefresh();
  const [createOpen, setCreateOpen] = useState(false);
  const [made, setMade] = useState("");

  return (
    <PageShell>
      <PageHeader
        title="Checkouts"
        description="Every checkout that was opened. A link you make here takes one payment and ends after 24 hours."
        action={<Button onClick={() => setCreateOpen(true)}>New checkout link</Button>}
      />
      <SearchField label="Search product or customer ID" resets={LIST_RESETS} />
      <DataTable
        columns={columns}
        data={rows}
        paging={paging}
        emptyState={
          searched ? (
            <EmptyState title="No checkouts found" description="No checkout fits this search." />
          ) : (
            <EmptyState
              title="No checkouts yet"
              description="Make a checkout link and send it to a customer."
            />
          )
        }
      />
      <FormDialog
        open={createOpen}
        onOpenChange={setCreateOpen}
        title="New checkout link"
        description="It takes one payment and ends after 24 hours."
        submitLabel="Make link"
        onSubmit={async (read) => {
          const answer = await send<{ url: string }>("POST", "/api/checkout-links", {
            productId: read("productId"),
            customerId: read("customerId"),
            successUrl: read("successUrl"),
            cancelUrl: read("cancelUrl"),
          });
          setMade(answer.url);
          refresh();
        }}
      >
        <ProductField products={products} />
        <Field label="Customer ID (optional)" name="customerId" hint="Your own name for the customer." />
        <Field
          label="Page after payment (optional)"
          name="successUrl"
          type="url"
          placeholder="https://…"
        />
        <Field
          label="Page after cancelling (optional)"
          name="cancelUrl"
          type="url"
          placeholder="https://…"
        />
      </FormDialog>
      <Dialog open={made !== ""} onOpenChange={(open) => !open && setMade("")}>
        <DialogContent className="border-border bg-surface-1 sm:max-w-[480px]">
          <DialogHeader>
            <DialogTitle>Your checkout link</DialogTitle>
            <DialogDescription>Send it to one customer. You can copy it again from the list.</DialogDescription>
          </DialogHeader>
          <CopyableField label="Link" value={made} />
          <DialogFooter>
            <Button onClick={() => setMade("")}>Done</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </PageShell>
  );
}
