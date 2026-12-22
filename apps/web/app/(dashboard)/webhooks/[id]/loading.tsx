import { LoadingState, PageShell } from "@/components/paykit";

export default function Loading() {
  return (
    <PageShell>
      <LoadingState variant="detail" />
    </PageShell>
  );
}
