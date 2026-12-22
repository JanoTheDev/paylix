import { getUsableTokens } from "@paylix/config/networks";
import { customers, paymentRequests } from "@paylix/db/schema";
import { and, eq } from "drizzle-orm";
import { tokenDecimalsFor } from "@/app/api/_shared/token-scale";
import { db } from "@/lib/db";
import { resolveDeploymentForMode } from "@/lib/deployment";
import { readListPage, type SearchParams } from "@/lib/list-page";
import { orgScope } from "@/lib/org-scope";
import { canMailRequests, paymentRequestUrl } from "@/lib/payment-requests";
import { getActiveOrgOrRedirect } from "@/lib/require-active-org";
import { requestFilter } from "./filters";
import PaymentRequestsView, { type Coin } from "./payment-requests-view";

/** The coins of the one network this server takes payments on. */
function coins(livemode: boolean): Coin[] {
  try {
    const { networkKey, network } = resolveDeploymentForMode(livemode);
    return getUsableTokens(network, "one_time").map(({ symbol, decimals }) => ({
      networkKey,
      networkName: network.displayLabel,
      symbol,
      decimals,
    }));
  } catch {
    return []; // No contracts for this mode: nothing can be billed.
  }
}

export default async function PaymentRequestsPage({ searchParams }: { searchParams: SearchParams }) {
  const ctx = await getActiveOrgOrRedirect();
  const scope = orgScope(paymentRequests, ctx);
  const list = await readListPage("/payment-requests", searchParams, paymentRequests, scope);
  const [found, canMail] = await Promise.all([
    db
      .select({
        id: paymentRequests.id,
        tokenHash: paymentRequests.tokenHash,
        status: paymentRequests.status,
        customerId: customers.customerId,
        recipientName: paymentRequests.recipientName,
        recipientEmail: paymentRequests.recipientEmail,
        lines: paymentRequests.lines,
        amount: paymentRequests.amount,
        taxRateBps: paymentRequests.taxRateBps,
        taxLabel: paymentRequests.taxLabel,
        networkKey: paymentRequests.networkKey,
        tokenSymbol: paymentRequests.tokenSymbol,
        note: paymentRequests.note,
        dueAt: paymentRequests.dueAt,
        remindersEnabled: paymentRequests.remindersEnabled,
        sentAt: paymentRequests.sentAt,
        createdAt: paymentRequests.createdAt,
      })
      .from(paymentRequests)
      .leftJoin(customers, eq(customers.id, paymentRequests.customerId))
      .where(and(requestFilter(ctx, list.q, list.params.get("status")), list.page.where))
      .orderBy(...list.page.orderBy)
      .limit(list.page.limit + 1),
    canMailRequests(ctx.organizationId),
  ]);
  const { rows, paging } = list.finish(found);

  // The file holds what the list shows, over all its pages.
  const wanted = new URLSearchParams();
  for (const name of ["q", "status", "from", "to"]) {
    const value = list.params.get(name);
    if (value) wanted.set(name, value);
  }
  return (
    <PaymentRequestsView
      rows={rows.map(({ tokenHash, amount, ...row }) => ({
        ...row,
        amount: amount.toString(),
        decimals: tokenDecimalsFor(row.networkKey, row.tokenSymbol) ?? 0,
        overdue: row.status === "open" && row.dueAt !== null && row.dueAt.getTime() < Date.now(),
        url: paymentRequestUrl({ id: row.id, tokenHash }),
      }))}
      paging={paging}
      coins={coins(ctx.livemode)}
      canMail={canMail}
      filtered={wanted.size > 0}
      exportHref={`/payment-requests/export?${wanted}`}
    />
  );
}
