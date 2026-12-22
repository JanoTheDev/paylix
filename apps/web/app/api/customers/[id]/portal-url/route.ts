import { NextResponse } from "next/server";
import { apiError } from "@/lib/api-error";
import { apiRoute } from "@/lib/api-route";
import { findCustomer } from "@/lib/find-customer";
import { signPortalToken } from "@/lib/portal-tokens";

export const GET = apiRoute<{ id: string }>(
  { allowKey: true },
  async (_request, caller, { id }) => {
    const customer = await findCustomer(caller, id);
    if (!customer) return apiError("not_found", "Customer not found", 404);

    // signPortalToken throws when BETTER_AUTH_SECRET is unset or too short:
    // the operator's mistake, not the caller's.
    let token: string;
    try {
      token = signPortalToken(customer.id);
    } catch {
      return apiError(
        "portal_not_configured",
        "Customer portal links are unavailable: BETTER_AUTH_SECRET is not configured.",
        500,
      );
    }
    const baseUrl = process.env.BETTER_AUTH_URL || "http://localhost:3000";
    return NextResponse.json({ url: `${baseUrl}/portal/${customer.id}?token=${token}` });
  },
);
