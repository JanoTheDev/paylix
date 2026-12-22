"use client";

import { AlertCircle } from "lucide-react";
import { Button } from "@/components/ui/button";

export default function CheckoutError({
  error,
}: {
  error: Error & { digest?: string };
}) {
  return (
    <div className="w-full max-w-[480px] rounded-xl border border-border bg-surface-1 p-8 text-center">
      <div className="mb-3 flex justify-center">
        <AlertCircle size={40} strokeWidth={1.5} className="text-destructive" />
      </div>
      <h1 className="mb-2 text-xl font-semibold tracking-tight">
        We couldn&apos;t load this checkout
      </h1>
      <p className="text-sm leading-relaxed text-foreground-muted">
        Try again, or contact the shop if this keeps happening. A payment you
        already confirmed goes on without this page.
      </p>
      {error.digest && (
        <p className="mt-3 font-mono text-[11px] text-foreground-dim">
          Reference: {error.digest}
        </p>
      )}
      <Button variant="outline" className="mt-6" onClick={() => window.location.reload()}>
        Try again
      </Button>
    </div>
  );
}
