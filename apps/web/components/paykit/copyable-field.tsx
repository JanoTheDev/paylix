import { cn } from "@/lib/utils";
import { CopyIconButton } from "./copy-icon-button";

interface CopyableFieldProps {
  value: string;
  label?: string;
  mono?: boolean;
  className?: string;
}

export function CopyableField({
  value,
  label,
  mono = true,
  className,
}: CopyableFieldProps) {
  return (
    <div className={cn("flex min-w-0 flex-col gap-1.5", className)}>
      {label && (
        <span className="text-xs font-medium uppercase tracking-wider text-foreground-dim">
          {label}
        </span>
      )}
      <div className="flex items-center gap-2 rounded-md border border-border bg-surface-2 px-3 py-2">
        <span
          className={cn(
            "flex-1 truncate text-sm text-foreground",
            mono && "font-mono tabular-nums",
          )}
        >
          {value}
        </span>
        <CopyIconButton
          value={value}
          label={label ? `Copy ${label}` : "Copy"}
          className="h-7 w-7"
        />
      </div>
    </div>
  );
}
