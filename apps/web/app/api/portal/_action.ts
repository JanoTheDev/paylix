import { type Customer, subscriptions } from "@paylix/db/schema";
import { eq } from "drizzle-orm";
import { NextResponse } from "next/server";
import { apiError } from "@/lib/api-error";
import type { CheckoutFailure } from "@/lib/checkout-sessions";
import { requirePortalCustomer } from "@/lib/portal-auth";
import type { Access } from "@/lib/subscription-actions";
import { clientIp } from "../_shared/client-ip";
import { readJsonBody } from "../_shared/http";

export type PortalBody = Record<string, unknown>;

export function customerAccess(request: Request, customer: Customer): Access {
  return {
    by: "customer",
    owns: eq(subscriptions.customerId, customer.id),
    ipAddress: clientIp(request),
  };
}

/** POST { customerId, subscriptionId, ... } from the portal page. */
export function portalAction<T extends { ok: true }>(
  run: (
    access: Access,
    subscriptionId: string,
    body: PortalBody,
    customer: Customer,
  ) => Promise<T | CheckoutFailure | NextResponse>,
  answer: (result: T) => object = () => ({ ok: true }),
  options: { allowDeleted?: boolean } = {},
) {
  return async (request: Request): Promise<Response> => {
    const read = await readJsonBody(request);
    if (!read.ok) return read.response;
    const body = (read.data && typeof read.data === "object" ? read.data : {}) as PortalBody;
    const portal = await requirePortalCustomer(request, body, options);
    if (!portal.ok) return portal.response;
    const result = await run(
      customerAccess(request, portal.customer),
      typeof body.subscriptionId === "string" ? body.subscriptionId : "",
      body,
      portal.customer,
    );
    if (result instanceof NextResponse) return result;
    return result.ok
      ? NextResponse.json(answer(result))
      : apiError(result.code, result.message, result.status);
  };
}
