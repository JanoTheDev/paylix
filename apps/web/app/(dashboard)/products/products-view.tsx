"use client";

import Link from "next/link";
import { useState } from "react";
import { LIST_RESETS } from "@/app/(dashboard)/list-filters";
import { Button } from "@/components/ui/button";
import {
  PageShell,
  PageHeader,
  DataTable,
  EmptyState,
  CopyIconButton,
  ConfirmDialog,
  SearchField,
  col,
} from "@/components/paykit";
import { useRefresh } from "@/components/refresh";
import { errorMessage } from "@/lib/error-message";
import { GenerateLinkButton } from "./generate-link-button";

export type ProductRow = {
  id: string;
  name: string;
  type: string;
  billingInterval: string | null;
  state: "active" | "inactive";
};

function formatInterval(interval: string | null): string {
  if (!interval) return "—";
  return interval.charAt(0).toUpperCase() + interval.slice(1);
}

function truncateId(id: string): string {
  if (id.length <= 14) return id;
  return `${id.slice(0, 8)}…${id.slice(-4)}`;
}

const columns = [
  col.text<ProductRow>("name", "Name"),
  {
    id: "productId",
    header: "ID",
    cell: ({ row }: { row: { original: ProductRow } }) => (
      <div className="flex items-center gap-1.5">
        <span className="font-mono text-xs text-foreground-muted">
          {truncateId(row.original.id)}
        </span>
        <CopyIconButton value={row.original.id} label="Copy product ID" />
      </div>
    ),
  },
  col.status<ProductRow>("type", "Type", "productType"),
  {
    accessorKey: "billingInterval",
    header: "Interval",
    cell: ({ row }: { row: { original: ProductRow } }) => (
      <span className="text-foreground-muted">
        {formatInterval(row.original.billingInterval)}
      </span>
    ),
  },
  col.status<ProductRow>("state", "Status", "productState"),
];

interface ProductsViewProps {
  rows: ProductRow[];
  paging: { olderHref: string | null; newestHref: string | null };
  searched: boolean;
}

export default function ProductsView({ rows, paging, searched }: ProductsViewProps) {
  const refresh = useRefresh();
  const [archiving, setArchiving] = useState<ProductRow | null>(null);

  async function archive(product: ProductRow) {
    const res = await fetch(`/api/products/${product.id}`, { method: "DELETE" });
    if (!res.ok) {
      throw new Error(errorMessage(await res.json().catch(() => null), "Please try again."));
    }
    refresh();
  }

  const actions = col.actions<ProductRow>((row) => (
    <div className="flex items-center gap-1">
      {row.state === "active" && <GenerateLinkButton productId={row.id} />}
      <Button variant="ghost" size="sm" asChild>
        <Link href={`/products/${row.id}/edit`}>Edit</Link>
      </Button>
      {row.state === "active" && (
        <Button variant="ghost" size="sm" onClick={() => setArchiving(row)}>
          Archive
        </Button>
      )}
    </div>
  ));

  return (
    <PageShell>
      <PageHeader
        title="Products"
        description="The things you sell — one-time or recurring."
        action={
          <Button asChild>
            <Link href="/products/new">Create Product</Link>
          </Button>
        }
      />
      <SearchField label="Search products" resets={LIST_RESETS} />
      <DataTable
        columns={[...columns, actions]}
        data={rows}
        paging={paging}
        emptyState={
          searched ? (
            <EmptyState title="No products found" description="No product has this name or ID." />
          ) : (
          <EmptyState
            title="No products yet"
            description="Create your first product to start accepting payments."
            action={
              <Button variant="outline" asChild>
                <Link href="/products/new">Create your first product</Link>
              </Button>
            }
          />
          )
        }
      />
      <ConfirmDialog
        open={archiving !== null}
        onOpenChange={(open) => !open && setArchiving(null)}
        title={`Archive ${archiving?.name ?? "this product"}?`}
        description="Nobody can buy it any more, and it cannot be made active again here. Running subscriptions keep being charged."
        confirmLabel="Archive"
        variant="destructive"
        onConfirm={async () => {
          if (archiving) await archive(archiving);
        }}
      />
    </PageShell>
  );
}
