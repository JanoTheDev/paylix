"use client";

import { Plus, X } from "lucide-react";
import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { fromNativeUnits, toNativeUnits } from "@/lib/amounts";
import { Field, SELECT_CLASS } from "../form-dialog";
import type { Coin, RequestRow } from "./payment-requests-view";

const MAX_LINES = 50;

type Read = (name: string) => string | undefined;

/** The server names a tax without a label itself, and does so again for a new rate. */
const ownLabel = (label: string | null) =>
  label && !/^Tax [\d.]+%$/.test(label) ? label : undefined;

/** The fields of a bill. Values stay in the form; `readRequest` reads them. */
export function RequestFields({
  row,
  coins,
  canMail,
}: {
  row?: RequestRow;
  coins: Coin[];
  canMail: boolean;
}) {
  const [lines, setLines] = useState(() => (row?.lines ?? [null]).map((_, i) => i));
  return (
    <>
      <Field label="Name (optional)" name="name" maxLength={200} defaultValue={row?.recipientName ?? ""} />
      <Field
        label="Email"
        name="email"
        type="email"
        maxLength={254}
        defaultValue={row?.recipientEmail ?? ""}
        hint="The bill and its reminders go here. Not needed when you give a customer ID."
      />
      {!row && (
        <Field
          label="Customer ID (optional)"
          name="customerId"
          hint="Your own ID of a customer you already have."
        />
      )}
      {!row && (
        <Field label="Coin">
          {(id) => (
            <select id={id} name="coin" required className={SELECT_CLASS}>
              {coins.map((coin) => (
                <option key={coin.symbol} value={coin.symbol}>
                  {coin.symbol} on {coin.networkName}
                </option>
              ))}
            </select>
          )}
        </Field>
      )}

      <fieldset className="flex flex-col gap-3">
        <legend className="mb-2 text-sm font-medium">What the bill is for</legend>
        <input type="hidden" name="lines" value={lines.join()} />
        {lines.map((key, i) => {
          const line = row?.lines[key];
          const label = (text: string) => (lines.length > 1 ? `${text}, line ${i + 1}` : text);
          return (
            <div key={key} className="grid grid-cols-[4.5rem_1fr_auto] gap-2">
              <Input
                name={`description-${key}`}
                aria-label={label("Description")}
                placeholder="Design work"
                required
                maxLength={200}
                defaultValue={line?.description}
                className="col-span-3"
              />
              <Input
                name={`quantity-${key}`}
                aria-label={label("Quantity")}
                type="number"
                min={1}
                max={100_000}
                step={1}
                required
                defaultValue={line?.quantity ?? 1}
              />
              <Input
                name={`price-${key}`}
                aria-label={label("Price of one")}
                placeholder="Price of one, such as 150.00"
                inputMode="decimal"
                pattern="\d+(\.\d+)?"
                title="A number such as 150 or 150.50"
                required
                defaultValue={line && row ? fromNativeUnits(BigInt(line.unitAmount), row.decimals) : undefined}
              />
              <Button
                type="button"
                variant="ghost"
                size="icon"
                aria-label={`Remove line ${i + 1}`}
                disabled={lines.length === 1}
                onClick={() => setLines(lines.filter((other) => other !== key))}
              >
                <X className="size-4" />
              </Button>
            </div>
          );
        })}
        <Button
          type="button"
          variant="outline"
          size="sm"
          className="self-start"
          disabled={lines.length >= MAX_LINES}
          onClick={() => setLines([...lines, Math.max(...lines) + 1])}
        >
          <Plus className="mr-2 size-4" />
          Add a line
        </Button>
      </fieldset>

      <div className="grid grid-cols-2 gap-3">
        <Field
          label="Tax in percent (optional)"
          name="tax"
          type="number"
          min={0}
          max={100}
          step={0.01}
          defaultValue={row?.taxRateBps ? row.taxRateBps / 100 : ""}
        />
        <Field
          label="Tax name (optional)"
          name="taxLabel"
          maxLength={64}
          placeholder="VAT"
          defaultValue={ownLabel(row?.taxLabel ?? null)}
        />
      </div>
      <Field
        label="Due date (optional)"
        name="due"
        type="date"
        defaultValue={row?.dueAt ? row.dueAt.toISOString().slice(0, 10) : ""}
        hint="A bill can still be paid after it."
        className="dark:[color-scheme:dark]"
      />
      <Field label="Note (optional)">
        {(id) => <Textarea id={id} name="note" maxLength={2000} defaultValue={row?.note ?? ""} />}
      </Field>
      <label className="flex items-start gap-2 text-sm">
        <input
          type="checkbox"
          name="reminders"
          defaultChecked={row?.remindersEnabled ?? true}
          className="mt-1 accent-primary"
        />
        Remind them by mail three days before the due date and the day after it
      </label>
      {!row && (
        <label className="flex items-start gap-2 text-sm">
          <input
            type="checkbox"
            name="send"
            disabled={!canMail}
            defaultChecked={canMail}
            className="mt-1 accent-primary"
          />
          {canMail
            ? "Mail the bill now"
            : "Send the link yourself: these mails are off, or no owner has confirmed their address"}
        </label>
      )}
    </>
  );
}

/** What the API takes, from the form. Throws words for the merchant. */
export function readRequest(read: Read, decimals: number, before?: Date | null) {
  const tax = read("tax");
  const due = read("due");
  const sameDay = due !== undefined && before?.toISOString().startsWith(due);
  return {
    recipientName: read("name"),
    recipientEmail: read("email"),
    lines: (read("lines") ?? "").split(",").map((key) => ({
      description: read(`description-${key}`) ?? "",
      quantity: Number(read(`quantity-${key}`)),
      unitAmount: toNativeUnits(read(`price-${key}`) ?? "", decimals).toString(),
    })),
    taxRateBps: tax ? Math.round(Number(tax) * 100) : undefined,
    taxLabel: read("taxLabel"),
    note: read("note"),
    // To the end of that day, unless an API caller had chosen an hour.
    dueAt: sameDay ? before?.toISOString() : due && `${due}T23:59:59.000Z`,
    remindersEnabled: read("reminders") === "on",
  };
}
