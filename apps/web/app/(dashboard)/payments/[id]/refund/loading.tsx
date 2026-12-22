import { LoadingState, PageShell } from "@/components/paykit";

export default function Loading() {
  return (
    <PageShell size="sm">
      <LoadingState variant="detail" />
    </PageShell>
  );
}
