"use client";

import type { ColumnDef } from "@tanstack/react-table";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { toast } from "sonner";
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
import { formatAmount, formatDate } from "@/lib/format";
import { send } from "@/lib/send";
import { Field, FormDialog, SELECT_CLASS } from "../form-dialog";
import { LIST_RESETS } from "../list-filters";

type Coupon = {
  id: string;
  code: string;
  type: "percent" | "fixed";
  percentOff: number | null;
  amountOffCents: number | null;
  duration: "once" | "forever" | "repeating";
  durationInCycles: number | null;
  maxRedemptions: number | null;
  redemptionCount: number;
  redeemBy: Date | null;
  firstTimeCustomerOnly: boolean;
  isActive: boolean;
  createdAt: Date;
};

const count = (n: number) => n.toLocaleString("en-US");

function stateOf(coupon: Coupon) {
  if (!coupon.isActive) return "Archived";
  if (coupon.redeemBy && coupon.redeemBy.getTime() <= Date.now()) return "Ended";
  if (coupon.maxRedemptions !== null && coupon.redemptionCount >= coupon.maxRedemptions) {
    return "Used up";
  }
  return "Active";
}

export default function CouponsView({
  rows,
  paging,
  searched,
}: {
  rows: Coupon[];
  paging: { olderHref: string | null; newestHref: string | null };
  searched: boolean;
}) {
  const router = useRouter();
  const [createOpen, setCreateOpen] = useState(false);
  const [type, setType] = useState<Coupon["type"]>("percent");
  const [duration, setDuration] = useState<Coupon["duration"]>("once");
  const [archiving, setArchiving] = useState<Coupon | null>(null);

  const columns: ColumnDef<Coupon, unknown>[] = [
    col.mono<Coupon>("code", "Code"),
    {
      id: "discount",
      header: "Discount",
      cell: ({ row: { original: c } }) =>
        c.type === "percent" ? `${c.percentOff}% off` : `${formatAmount(c.amountOffCents ?? 0)} off`,
    },
    {
      id: "duration",
      header: "Applies to",
      cell: ({ row: { original: c } }) =>
        c.duration === "once"
          ? "First charge"
          : c.duration === "forever"
            ? "All charges"
            : `First ${c.durationInCycles} charges`,
    },
    {
      id: "limits",
      header: "Limits",
      cell: ({ row: { original: c } }) =>
        [
          c.redeemBy && `until ${formatDate(c.redeemBy)}`,
          c.firstTimeCustomerOnly && "new customers",
        ]
          .filter(Boolean)
          .join(", ") || "—",
    },
    {
      accessorKey: "redemptionCount",
      header: "Used",
      cell: ({ row: { original: c } }) =>
        c.maxRedemptions === null
          ? count(c.redemptionCount)
          : `${count(c.redemptionCount)} of ${count(c.maxRedemptions)}`,
    },
    {
      id: "state",
      header: "Status",
      cell: ({ row }) => {
        const state = stateOf(row.original);
        return <Badge variant={state === "Active" ? "success" : "warning"}>{state}</Badge>;
      },
    },
    col.date<Coupon>("createdAt", "Created"),
    col.actions<Coupon>((row) =>
      row.isActive ? (
        <ActionMenu
          items={[
            { label: "Archive", variant: "destructive", onSelect: () => setArchiving(row) },
          ]}
        />
      ) : null,
    ),
  ];

  function openCreate(open: boolean) {
    setType("percent");
    setDuration("once");
    setCreateOpen(open);
  }

  return (
    <PageShell>
      <PageHeader
        title="Coupons"
        description="Discount codes that buyers enter at the checkout."
        action={<Button onClick={() => openCreate(true)}>New coupon</Button>}
      />
      <SearchField label="Search codes" resets={LIST_RESETS} />
      <DataTable
        columns={columns}
        data={rows}
        paging={paging}
        emptyState={
          searched ? (
            <EmptyState title="No coupons found" description="No code contains this text." />
          ) : (
            <EmptyState
              title="No coupons yet"
              description="Create a discount code to offer buyers at the checkout."
            />
          )
        }
      />

      <FormDialog
        open={createOpen}
        onOpenChange={openCreate}
        title="New coupon"
        description="Buyers can type the code in small or capital letters."
        submitLabel="Create coupon"
        onSubmit={async (read) => {
          const max = read("max");
          const until = read("until");
          await send("POST", "/api/coupons", {
            code: read("code"),
            type,
            duration,
            ...(type === "percent"
              ? { percentOff: Number(read("percent")) }
              : { amountOffCents: Math.round(Number(read("amount")) * 100) }),
            ...(duration === "repeating" ? { durationInCycles: Number(read("cycles")) } : {}),
            ...(max ? { maxRedemptions: Number(max) } : {}),
            // The day itself still counts.
            ...(until ? { redeemBy: `${until}T23:59:59.999Z` } : {}),
            firstTimeCustomerOnly: read("firstTime") === "on",
          });
          toast.success("Coupon created");
          router.refresh();
        }}
      >
        <Field label="Code" name="code" required minLength={2} maxLength={40} placeholder="SPRING25" />
        <Field label="Discount">
          {(id) => (
            <select
              id={id}
              value={type}
              onChange={(e) => setType(e.target.value as Coupon["type"])}
              className={SELECT_CLASS}
            >
              <option value="percent">Percent</option>
              <option value="fixed">Fixed amount</option>
            </select>
          )}
        </Field>
        {type === "percent" ? (
          <Field
            label="Percent off"
            name="percent"
            type="number"
            required
            min={1}
            max={100}
            step={1}
            placeholder="25"
          />
        ) : (
          <Field
            label="Amount off in US dollars"
            name="amount"
            type="number"
            required
            min={0.01}
            step={0.01}
            placeholder="5.00"
          />
        )}
        <Field label="Applies to">
          {(id) => (
            <select
              id={id}
              value={duration}
              onChange={(e) => setDuration(e.target.value as Coupon["duration"])}
              className={SELECT_CLASS}
            >
              <option value="once">The first charge</option>
              <option value="repeating">A number of charges</option>
              <option value="forever">All charges</option>
            </select>
          )}
        </Field>
        {duration === "repeating" && (
          <Field
            label="Number of charges"
            name="cycles"
            type="number"
            required
            min={1}
            max={120}
            step={1}
          />
        )}
        <Field
          label="Most uses (optional)"
          name="max"
          type="number"
          min={1}
          max={2_147_483_647}
          step={1}
          placeholder="No limit"
        />
        <Field label="Last day (optional, UTC)" name="until" type="date" />
        <label className="flex items-center gap-2 text-sm">
          <input type="checkbox" name="firstTime" className="size-4 rounded border-border" />
          Only for customers who have not paid before
        </label>
      </FormDialog>

      <ConfirmDialog
        open={archiving !== null}
        onOpenChange={(open) => !open && setArchiving(null)}
        title={`Archive ${archiving?.code ?? "this coupon"}?`}
        description="Nobody can use the code any more. Discounts already given stay."
        confirmLabel="Archive"
        variant="destructive"
        onConfirm={async () => {
          await send("DELETE", `/api/coupons/${archiving?.id}`);
          router.refresh();
        }}
      />
    </PageShell>
  );
}
