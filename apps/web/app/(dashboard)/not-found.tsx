import Link from "next/link";
import { EmptyState, PageShell } from "@/components/paykit";
import { Button } from "@/components/ui/button";

export default function DashboardNotFound() {
  return (
    <PageShell>
      <EmptyState
        title="Not found"
        description="This does not exist in the team and mode you are in."
        action={
          <Button variant="outline" asChild>
            <Link href="/overview">Back to overview</Link>
          </Button>
        }
      />
    </PageShell>
  );
}
