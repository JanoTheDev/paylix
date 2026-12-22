import { customers } from "@paylix/db/schema";
import { and, eq, isNull } from "drizzle-orm";
import { NextResponse } from "next/server";
import { apiError } from "@/lib/api-error";
import { apiRoute } from "@/lib/api-route";
import { deleteCustomerSchema } from "@/lib/api-schemas/customers";
import { recordAudit } from "@/lib/audit";
import { eraseCustomer, liveSubscriptions } from "@/lib/customer-data";
import { db } from "@/lib/db";
import { findCustomer } from "@/lib/find-customer";
import { withIdempotency } from "@/lib/idempotency";
import { PRIVILEGED_ROLES } from "@/lib/require-active-org";
import { clientIp } from "../../../_shared/client-ip";
import { parseJsonBody, parseWith } from "../../../_shared/http";

/**
 * Hides a customer. With `{"erase": true}` their personal data is removed too,
 * also from a customer who was deleted before.
 */
export const POST = apiRoute<{ id: string }>(
  { allowKey: true, roles: PRIVILEGED_ROLES },
  (request, caller, { id }) =>
    withIdempotency(request, caller, async (rawBody) => {
      const body = parseJsonBody(rawBody);
      if (!body.ok) return body.response;
      const parsed = parseWith(deleteCustomerSchema, body.data ?? {});
      if (!parsed.ok) return parsed.response;
      const erase = parsed.data.erase ?? false;

      const customer = await findCustomer(caller, id, { includeDeleted: erase });
      if (!customer) return apiError("not_found", "Customer not found", 404);

      const { paying, live } = erase
        ? await eraseCustomer(customer)
        : { paying: false, live: await liveSubscriptions(db, customer.id) };
      if (paying) {
        return apiError(
          "relay_in_flight",
          "A payment of this customer is being sent. Try again when it is done.",
          409,
        );
      }
      if (erase && live.length > 0) {
        return apiError(
          "invalid_state",
          `Cancel the customer's subscriptions first: ${live.map((s) => s.id).join(", ")}`,
          409,
        );
      }
      if (!erase) {
        await db
          .update(customers)
          .set({ deletedAt: new Date() })
          .where(and(eq(customers.id, customer.id), isNull(customers.deletedAt)));
      }

      void recordAudit({
        organizationId: caller.organizationId,
        livemode: caller.livemode,
        userId: caller.userId,
        apiKeyId: caller.apiKeyId,
        action: erase ? "customer.erased" : "customer.deleted",
        resourceType: "customer",
        resourceId: customer.id,
        ipAddress: clientIp(request),
      });
      // Deleting does not stop a subscription; say which ones go on.
      return NextResponse.json({
        ok: true,
        erased: erase,
        liveSubscriptions: live.map((s) => s.id),
      });
    }),
);
