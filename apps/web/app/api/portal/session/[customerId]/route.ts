import { NextResponse } from "next/server";
import { isUuid } from "@/app/api/_shared/pagination";
import { setPortalCookie } from "@/lib/portal-auth";
import { verifyPortalToken } from "@/lib/portal-tokens";

/**
 * Answers /portal/<customer>?token=... (next.config.ts): swaps the token of a
 * portal link for a cookie and drops it from the address.
 */
export async function GET(request: Request, { params }: { params: Promise<{ customerId: string }> }) {
  const { customerId } = await params;
  const token = new URL(request.url).searchParams.get("token") ?? "";
  const known = isUuid(customerId);
  const response = new NextResponse(null, {
    status: 303,
    headers: {
      Location: known ? `/portal/${customerId}` : "/portal",
      "Referrer-Policy": "no-referrer",
      "Cache-Control": "no-store",
    },
  });
  if (known && verifyPortalToken(token, customerId)) {
    setPortalCookie(response, customerId);
  }
  return response;
}
