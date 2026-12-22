"use client";

import { type ComponentProps, type ReactNode, useId, useState } from "react";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { errorMessage } from "@/lib/error-message";

export const SELECT_CLASS =
  "h-9 w-full rounded-md border border-border bg-background px-3 text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring";

/**
 * A short form in a dialog. The fields keep their own values and are read when
 * the form is sent, so opening it again always starts clean. `onSubmit` throws
 * when it fails: the dialog then stays open and shows the message.
 */
export function FormDialog({
  open,
  onOpenChange,
  title,
  description,
  submitLabel,
  destructive = false,
  onSubmit,
  children,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: string;
  description?: string;
  submitLabel: string;
  destructive?: boolean;
  /** Gets the trimmed text of a field, or undefined when it is empty. */
  onSubmit: (read: (name: string) => string | undefined) => Promise<void>;
  children?: ReactNode;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  function close() {
    if (busy) return;
    setError("");
    onOpenChange(false);
  }

  async function submit(form: HTMLFormElement) {
    const data = new FormData(form);
    setBusy(true);
    setError("");
    try {
      await onSubmit((name) => String(data.get(name) ?? "").trim() || undefined);
      onOpenChange(false);
    } catch (err) {
      setError(errorMessage(err, "That did not work. Please try again."));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Dialog open={open} onOpenChange={(next) => (next ? onOpenChange(true) : close())}>
      <DialogContent className="max-h-[85vh] overflow-y-auto border-border bg-surface-1 sm:max-w-[480px]">
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
          {description && <DialogDescription>{description}</DialogDescription>}
        </DialogHeader>
        <form
          className="flex flex-col gap-4"
          onSubmit={(e) => {
            e.preventDefault();
            void submit(e.currentTarget);
          }}
        >
          {error && (
            <Alert variant="destructive" role="alert">
              <AlertDescription>{error}</AlertDescription>
            </Alert>
          )}
          {children}
          <DialogFooter>
            <Button type="button" variant="outline" onClick={close} disabled={busy}>
              Cancel
            </Button>
            <Button type="submit" variant={destructive ? "destructive" : "default"} disabled={busy}>
              {busy ? "Working…" : submitLabel}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

/** One labelled field. Give `children` for anything that is not a text input. */
export function Field({
  label,
  hint,
  children,
  ...input
}: { label: string; hint?: string; children?: (id: string) => ReactNode } & Omit<
  ComponentProps<typeof Input>,
  "children"
>) {
  const id = useId();
  return (
    <div className="flex flex-col gap-2">
      <Label htmlFor={id}>{label}</Label>
      {children ? (
        children(id)
      ) : (
        <Input id={id} aria-describedby={hint ? `${id}-hint` : undefined} {...input} />
      )}
      {hint && (
        <p id={`${id}-hint`} className="text-xs text-foreground-muted">
          {hint}
        </p>
      )}
    </div>
  );
}

export interface ProductOption {
  id: string;
  name: string;
  /** What it costs, or that the buyer chooses. */
  price: string;
}

export function ProductField({ products }: { products: ProductOption[] }) {
  return (
    <Field
      label="Product"
      hint={products.length === 0 ? "There is no active product with a price yet." : undefined}
    >
      {(id) => (
        <select id={id} name="productId" required defaultValue="" className={SELECT_CLASS}>
          <option value="" disabled>
            Pick a product
          </option>
          {products.map((product) => (
            <option key={product.id} value={product.id}>
              {product.name} ({product.price})
            </option>
          ))}
        </select>
      )}
    </Field>
  );
}
