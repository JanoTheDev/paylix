import { paymentLinks, products } from "@paylix/db/schema";
import { and, eq, ilike, or } from "drizzle-orm";
import { db } from "@/lib/db";
import { contains, readListPage, type SearchParams } from "@/lib/list-page";
import { orgScope } from "@/lib/org-scope";
import { paidThroughLink, paymentLinkUrl } from "@/lib/payment-links";
import { getActiveOrgOrRedirect } from "@/lib/require-active-org";
import { productOptions } from "../product-options";
import PaymentLinksView from "./payment-links-view";

export default async function PaymentLinksPage({ searchParams }: { searchParams: SearchParams }) {
  const ctx = await getActiveOrgOrRedirect();
  const scope = orgScope(paymentLinks, ctx);
  const list = await readListPage("/payment-links", searchParams, paymentLinks, scope);
  const like = contains(list.q);
  const [found, options] = await Promise.all([
    db
      .select({
        id: paymentLinks.id,
        name: paymentLinks.name,
        productName: products.name,
        networkKey: paymentLinks.networkKey,
        tokenSymbol: paymentLinks.tokenSymbol,
        isActive: paymentLinks.isActive,
        maxRedemptions: paymentLinks.maxRedemptions,
        paid: paidThroughLink,
        createdAt: paymentLinks.createdAt,
      })
      .from(paymentLinks)
      .innerJoin(products, eq(products.id, paymentLinks.productId))
      .where(
        and(
          scope,
          list.page.where,
          list.q ? or(ilike(paymentLinks.name, like), ilike(products.name, like)) : undefined,
        ),
      )
      .orderBy(...list.page.orderBy)
      .limit(list.page.limit + 1),
    productOptions(ctx),
  ]);
  const { rows, paging } = list.finish(found);
  return (
    <PaymentLinksView
      rows={rows.map((row) => ({ ...row, url: paymentLinkUrl(row.id) }))}
      paging={paging}
      products={options}
      searched={list.q !== ""}
    />
  );
}
