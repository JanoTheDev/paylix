"use client";

import { TriangleAlert } from "lucide-react";
import { saveMode } from "@/components/mode-toggle";
import { useWorkspace } from "@/components/workspace";

export function ModeBanner() {
  const { mode, canSwitchMode, switching, switchTo } = useWorkspace();
  if (mode !== "test") return null;

  return (
    <div className="flex min-h-9 flex-wrap items-center justify-center gap-x-2 bg-warning/10 px-4 py-1 text-xs text-warning">
      <TriangleAlert size={13} strokeWidth={2} aria-hidden="true" />
      <span>You&apos;re in test mode. Data shown here isn&apos;t real.</span>
      {canSwitchMode && (
        <button
          type="button"
          onClick={() => switchTo(() => saveMode("live"))}
          disabled={switching}
          className="underline underline-offset-2 hover:text-warning/80 disabled:opacity-50"
        >
          Switch to live mode →
        </button>
      )}
    </div>
  );
}
