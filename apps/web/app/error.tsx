"use client";

import { startTransition } from "react";
import { ErrorState } from "@/components/paykit/feedback";
import { useRefresh } from "@/components/refresh";

export default function PageError({
  error,
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  const refresh = useRefresh();
  return (
    <main className="mx-auto flex min-h-screen w-full max-w-[480px] flex-col justify-center px-4 py-12">
      <ErrorState
        description={`This page could not be loaded. Please try again in a moment.${
          error.digest ? ` Reference: ${error.digest}` : ""
        }`}
        onRetry={() =>
          // reset() alone draws the same failed answer of the server again.
          startTransition(() => {
            refresh();
            reset();
          })
        }
      />
    </main>
  );
}
