import { NextResponse } from "next/server";
import { isUuid } from "@/app/api/_shared/pagination";
import { setPortalCookie } from "@/lib/portal-auth";
import { verifyPortalToken } from "@/lib/portal-tokens";

/** Swaps the token of a portal link for a cookie and drops it from the address. */
export function GET(request: Request) {
  const params = new URL(request.url).searchParams;
  const customerId = params.get("customerId") ?? "";
  const known = isUuid(customerId);
  const response = new NextResponse(null, {
    status: 303,
    headers: {
      Location: known ? `/portal/${customerId}` : "/portal",
      "Referrer-Policy": "no-referrer",
      "Cache-Control": "no-store",
    },
  });
  if (known && verifyPortalToken(params.get("token") ?? "", customerId)) {
    setPortalCookie(response, customerId);
  }
  return response;
}
