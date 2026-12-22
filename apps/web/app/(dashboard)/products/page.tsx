import { products } from "@paylix/db/schema";
import { and, eq, ilike, or } from "drizzle-orm";
import { isUuid } from "@/app/api/_shared/pagination";
import { db } from "@/lib/db";
import { contains, readListPage, type SearchParams } from "@/lib/list-page";
import { orgScope } from "@/lib/org-scope";
import { getActiveOrgOrRedirect } from "@/lib/require-active-org";
import ProductsView from "./products-view";

export default async function ProductsPage({ searchParams }: { searchParams: SearchParams }) {
  const ctx = await getActiveOrgOrRedirect();
  // Hidden products carry payment requests.
  const scope = and(orgScope(products, ctx), eq(products.isInternal, false));
  if (!scope) throw new Error("no scope");
  const list = await readListPage("/products", searchParams, products, scope);
  const { q } = list;

  const found = await db
    .select({
      id: products.id,
      name: products.name,
      type: products.type,
      billingInterval: products.billingInterval,
      isActive: products.isActive,
    })
    .from(products)
    .where(
      and(
        scope,
        list.page.where,
        q
          ? or(ilike(products.name, contains(q)), isUuid(q) ? eq(products.id, q) : undefined)
          : undefined,
      ),
    )
    .orderBy(...list.page.orderBy)
    .limit(list.page.limit + 1);
  const { rows, paging } = list.finish(found);

  return (
    <ProductsView
      rows={rows.map(({ isActive, ...row }) => ({
        ...row,
        state: isActive ? ("active" as const) : ("inactive" as const),
      }))}
      paging={paging}
      searched={q !== ""}
    />
  );
}
