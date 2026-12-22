"use client";

import { useRouter } from "next/navigation";
import { startTransition } from "react";
import { PageShell, PageHeader, ErrorState } from "@/components/paykit";

export default function DashboardError({
  error,
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  const router = useRouter();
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
            router.refresh();
            reset();
          })
        }
      />
    </PageShell>
  );
}
