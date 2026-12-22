"use client";

import { Switch } from "@/components/ui/switch";
import { useWorkspace } from "@/components/workspace";
import { errorMessage } from "@/lib/error-message";
import { cn } from "@/lib/utils";

export async function saveMode(mode: "test" | "live") {
  const res = await fetch("/api/mode", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ mode }),
  });
  if (!res.ok) {
    const body = await res.json().catch(() => null);
    throw new Error(errorMessage(body, "Could not switch the mode. Please try again."));
  }
}

export function ModeToggle() {
  const { mode, canSwitchMode, switching, switchTo } = useWorkspace();
  const isLive = mode === "live";
  return (
    <div
      className={cn(
        "rounded-md border px-3 py-2 text-xs font-medium",
        isLive
          ? "border-primary/30 bg-primary/5 text-primary"
          : "border-warning/30 bg-warning/5 text-warning",
      )}
    >
      <div className="flex items-center justify-between">
        <span className="font-mono uppercase tracking-wide">
          {isLive ? "Live mode" : "Test mode"}
        </span>
        {canSwitchMode && (
          <Switch
            checked={isLive}
            onCheckedChange={(live) => switchTo(() => saveMode(live ? "live" : "test"))}
            disabled={switching}
            aria-label="Live mode"
            size="sm"
          />
        )}
      </div>
      {!canSwitchMode && (
        <p className="mt-1 text-[11px] font-normal text-foreground-muted">
          {isLive
            ? "This server has no test network."
            : "This server has no live network."}
        </p>
      )}
    </div>
  );
}
