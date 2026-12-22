import { and, desc, isNull, sql } from "drizzle-orm";
import { db } from "@/lib/db";
import { customers } from "@paylix/db/schema";
import { resolveActiveOrg } from "@/lib/require-active-org";
import { orgScope } from "@/lib/org-scope";
import { csvFilename, csvStream } from "@/lib/csv-response";

export async function GET() {
  const ctx = await resolveActiveOrg();
  if (!ctx.ok) return ctx.response;
  const { organizationId, livemode } = ctx;

  const read = (last: { at: string; id: string } | null, limit: number) =>
    db
      .select({
        at: sql<string>`${customers.createdAt}::text`,
        id: customers.id,
        customerId: customers.customerId,
        email: customers.email,
        firstName: customers.firstName,
        lastName: customers.lastName,
        phone: customers.phone,
        country: customers.country,
        taxId: customers.taxId,
        walletAddress: customers.walletAddress,
        createdAt: customers.createdAt,
      })
      .from(customers)
      .where(
        and(
          orgScope(customers, { organizationId, livemode }),
          isNull(customers.deletedAt),
          // Postgres' own text of the time: a JavaScript date drops the microseconds.
          last
            ? sql`(${customers.createdAt}, ${customers.id}) < (${last.at}::timestamptz, ${last.id}::uuid)`
            : undefined,
        ),
      )
      .orderBy(desc(customers.createdAt), desc(customers.id))
      .limit(limit);

  const header = [
    "id",
    "customer_id",
    "created_at",
    "email",
    "first_name",
    "last_name",
    "phone",
    "country",
    "tax_id",
    "wallet_address",
  ];

  return csvStream(csvFilename("customers", livemode), header, read, (r) => [
    r.id,
    r.customerId,
    r.createdAt,
    r.email,
    r.firstName,
    r.lastName,
    r.phone,
    r.country,
    r.taxId,
    r.walletAddress,
  ]);
}
