"use client";

import { startTransition } from "react";
import { PageShell, PageHeader, ErrorState } from "@/components/paykit";
import { useRefresh } from "@/components/refresh";

export default function DashboardError({
  error,
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  const refresh = useRefresh();
  return (
    <PageShell>
      <PageHeader
        title="Something went wrong"
        description="This page could not be loaded."
      />
      <ErrorState
        title="Something went wrong"
        description={
          error.digest
            ? `We hit an unexpected error. Reference: ${error.digest}`
            : "We hit an unexpected error while loading this page."
        }
        onRetry={() =>
          // reset() alone draws the same failed answer of the server again.
          startTransition(() => {
            refresh();
            reset();
          })
        }
      />
    </PageShell>
  );
}
