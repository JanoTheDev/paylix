"use client";

import { useMemo, useState } from "react";
import { Plus, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { cn } from "@/lib/utils";
import { blankRow, type Row, sameMetadata, toObject, toRows } from "./metadata-rows";

interface MetadataEditorProps {
  value: Record<string, string>;
  onChange: (next: Record<string, string>) => void;
  disabled?: boolean;
  label?: string;
  description?: string;
  className?: string;
}

export function MetadataEditor({
  value,
  onChange,
  disabled = false,
  label = "Metadata",
  description,
  className,
}: MetadataEditorProps) {
  // The rows live here: an empty or duplicate key cannot be part of `value`.
  const [rows, setRows] = useState(() => toRows(value));
  const [seen, setSeen] = useState(value);
  if (value !== seen) {
    setSeen(value);
    // Another record, or a reset. What was typed here comes back unchanged.
    if (!sameMetadata(rows, value)) setRows(toRows(value));
  }

  const duplicates = useMemo(() => {
    const seen = new Set<string>();
    const dup = new Set<string>();
    for (const r of rows) {
      const k = r.key.trim();
      if (!k) continue;
      if (seen.has(k)) dup.add(k);
      seen.add(k);
    }
    return dup;
  }, [rows]);

  function update(next: Row[]) {
    setRows(next.length > 0 ? next : [blankRow()]);
    onChange(toObject(next));
  }

  function setRow(id: string, patch: Partial<Row>) {
    update(rows.map((r) => (r.id === id ? { ...r, ...patch } : r)));
  }

  function removeRow(id: string) {
    update(rows.filter((r) => r.id !== id));
  }

  function addRow() {
    setRows([...rows, blankRow()]);
  }

  // The editor is a repeating group, not a single control, so it is a
  // <fieldset>/<legend> and each input carries its own accessible name —
  // a bare <Label> with no `htmlFor` labels nothing.
  return (
    <fieldset className={cn("min-w-0 space-y-2", className)}>
      <div>
        <legend className="text-sm leading-none font-medium">{label}</legend>
        {description && (
          <p className="mt-0.5 text-xs text-foreground-muted">{description}</p>
        )}
      </div>
      <div className="flex flex-col gap-2">
        {rows.map((r, i) => {
          const isDup = r.key.trim() && duplicates.has(r.key.trim());
          return (
            <div key={r.id} className="flex items-start gap-2">
              <Input
                aria-label={`${label} key ${i + 1}`}
                aria-invalid={isDup ? true : undefined}
                placeholder="key"
                value={r.key}
                disabled={disabled}
                onChange={(e) => setRow(r.id, { key: e.target.value })}
                className={cn(
                  "flex-1 font-mono text-xs",
                  isDup && "border-destructive",
                )}
              />
              <Input
                aria-label={`${label} value ${i + 1}`}
                placeholder="value"
                value={r.value}
                disabled={disabled}
                onChange={(e) => setRow(r.id, { value: e.target.value })}
                className="flex-[2] font-mono text-xs"
              />
              <Button
                type="button"
                variant="ghost"
                size="icon"
                disabled={disabled}
                onClick={() => removeRow(r.id)}
                className="shrink-0"
                aria-label={
                  r.key.trim()
                    ? `Remove ${r.key.trim()}`
                    : `Remove ${label.toLowerCase()} row ${i + 1}`
                }
              >
                <X className="h-4 w-4" />
              </Button>
            </div>
          );
        })}
      </div>
      {duplicates.size > 0 && (
        <p role="alert" className="text-xs text-destructive">
          Duplicate keys are not allowed: {Array.from(duplicates).join(", ")}
        </p>
      )}
      <Button
        type="button"
        variant="outline"
        size="sm"
        disabled={disabled}
        onClick={addRow}
      >
        <Plus className="mr-1.5 h-3.5 w-3.5" /> Add row
      </Button>
    </fieldset>
  );
}
