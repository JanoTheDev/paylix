import { checkoutSessions, products } from "@paylix/db/schema";
import { and, eq, ilike, or } from "drizzle-orm";
import { isUuid } from "@/app/api/_shared/pagination";
import { tokenDecimalsFor } from "@/app/api/_shared/token-scale";
import { hasExpired } from "@/app/api/checkout/[id]/edit-session";
import { checkoutUrl } from "@/lib/checkout-sessions";
import { db } from "@/lib/db";
import { formatAmount } from "@/lib/format";
import { contains, readListPage, type SearchParams } from "@/lib/list-page";
import { orgScope } from "@/lib/org-scope";
import { getActiveOrgOrRedirect } from "@/lib/require-active-org";
import { productOptions } from "../product-options";
import CheckoutLinksView from "./checkout-links-view";

export default async function CheckoutLinksPage({ searchParams }: { searchParams: SearchParams }) {
  const ctx = await getActiveOrgOrRedirect();
  const scope = orgScope(checkoutSessions, ctx);
  const list = await readListPage("/checkout-links", searchParams, checkoutSessions, scope);
  const like = contains(list.q);
  const [found, options] = await Promise.all([
    db
      .select({
        id: checkoutSessions.id,
        clientSecret: checkoutSessions.clientSecret,
        relayTxHash: checkoutSessions.relayTxHash,
        relayInFlightAt: checkoutSessions.relayInFlightAt,
        productName: products.name,
        customerId: checkoutSessions.customerId,
        amount: checkoutSessions.amount,
        networkKey: checkoutSessions.networkKey,
        tokenSymbol: checkoutSessions.tokenSymbol,
        status: checkoutSessions.status,
        expiresAt: checkoutSessions.expiresAt,
        createdAt: checkoutSessions.createdAt,
      })
      .from(checkoutSessions)
      .innerJoin(products, eq(products.id, checkoutSessions.productId))
      .where(
        and(
          scope,
          list.page.where,
          list.q
            ? or(
                ilike(products.name, like),
                ilike(checkoutSessions.customerId, like),
                isUuid(list.q) ? eq(checkoutSessions.id, list.q) : undefined,
              )
            : undefined,
        ),
      )
      .orderBy(...list.page.orderBy)
      .limit(list.page.limit + 1),
    productOptions(ctx),
  ]);
  const { rows, paging } = list.finish(found);
  return (
    <CheckoutLinksView
      rows={rows.map((row) => {
        const status = hasExpired(row) ? "expired" : row.status;
        const decimals = tokenDecimalsFor(row.networkKey, row.tokenSymbol);
        return {
          id: row.id,
          productName: row.productName,
          customerId: row.customerId,
          createdAt: row.createdAt,
          expiresAt: row.expiresAt,
          status,
          // Without a currency there is no amount yet.
          amount:
            status === "awaiting_currency" || decimals === null || !row.tokenSymbol
              ? null
              : formatAmount(row.amount, { decimals, symbol: row.tokenSymbol }),
          url: checkoutUrl(row),
        };
      })}
      paging={paging}
      products={options}
      searched={list.q !== ""}
    />
  );
}
