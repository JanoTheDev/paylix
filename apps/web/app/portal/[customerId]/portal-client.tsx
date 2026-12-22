"use client";

import { useRouter } from "next/navigation";
import { useTransition } from "react";
import { EmptyState } from "@/components/paykit/empty-state";
import { PageHeader } from "@/components/paykit/page-header";
import { PageShell } from "@/components/paykit/page-shell";
import { Section } from "@/components/paykit/section";
import { History } from "./history";
import type { Portal } from "./load-portal";
import { SubscriptionCard } from "./subscription-card";

export function PortalClient({ portal }: { portal: Portal }) {
  const router = useRouter();
  const [refreshing, startRefresh] = useTransition();
  const refresh = () => startRefresh(() => router.refresh());
  const { customerId, shop, history } = portal;

  return (
    <PageShell size="sm">
      <PageHeader
        title={`Your account at ${shop}`}
        description={portal.name ? `Signed in as ${portal.name}` : undefined}
      />
      {!history && (
        <p className="rounded-lg border border-border bg-surface-1 p-4 text-sm text-foreground-muted">
          Your details at {shop} were deleted. You can still cancel what is running here.
        </p>
      )}
      <Section title="Subscriptions">
        {portal.subscriptions.length === 0 ? (
          <div className="rounded-lg border border-border bg-surface-1">
            <EmptyState title="No subscriptions" description="You have no subscription at this shop." />
          </div>
        ) : (
          <ul className="flex flex-col gap-3" aria-busy={refreshing}>
            {portal.subscriptions.map((sub) => (
              <SubscriptionCard
                key={sub.id}
                sub={sub}
                customerId={customerId}
                shop={shop}
                cancelOnly={!history}
                onChanged={refresh}
              />
            ))}
          </ul>
        )}
      </Section>
      {history && <History history={history} customerId={customerId} onChanged={refresh} />}
    </PageShell>
  );
}
