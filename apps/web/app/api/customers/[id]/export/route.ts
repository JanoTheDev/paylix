import { apiError } from "@/lib/api-error";
import { apiRoute } from "@/lib/api-route";
import { recordAudit } from "@/lib/audit";
import { exportCustomer } from "@/lib/customer-data";
import { findCustomer } from "@/lib/find-customer";
import { PRIVILEGED_ROLES } from "@/lib/require-active-org";
import { clientIp } from "../../../_shared/client-ip";

/** Everything stored about one customer, for a request to see their data. */
export const GET = apiRoute<{ id: string }>(
  { allowKey: true, roles: PRIVILEGED_ROLES },
  async (request, caller, { id }) => {
    const customer = await findCustomer(caller, id, { includeDeleted: true });
    if (!customer) return apiError("not_found", "Customer not found", 404);

    const data = await exportCustomer(customer);
    void recordAudit({
      organizationId: caller.organizationId,
      livemode: caller.livemode,
      userId: caller.userId,
      apiKeyId: caller.apiKeyId,
      action: "customer.exported",
      resourceType: "customer",
      resourceId: customer.id,
      ipAddress: clientIp(request),
    });
    return new Response(
      JSON.stringify(
        data,
        (_key, value) => (typeof value === "bigint" ? value.toString() : value),
        2,
      ),
      {
        headers: {
          "Content-Type": "application/json; charset=utf-8",
          "Content-Disposition": `attachment; filename="paylix-customer-${customer.id}.json"`,
        },
      },
    );
  },
);
