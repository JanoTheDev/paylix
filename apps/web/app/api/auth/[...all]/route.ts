import { auth } from "@/lib/auth";
import { CLIENT_IP_HEADER, getClientIp } from "@/lib/client-ip";

/**
 * better-auth counts sign-ins per address but refuses a forwarding chain it
 * cannot read, and then everybody shares one limit. It gets the address the
 * rest of the app uses, and never one the client put in this header itself.
 */
async function handler(request: Request): Promise<Response> {
  const headers = new Headers(request.headers);
  headers.delete(CLIENT_IP_HEADER);
  const ip = getClientIp(request);
  if (ip !== "unknown") headers.set(CLIENT_IP_HEADER, ip);

  const init: RequestInit & { duplex: "half" } = {
    method: request.method,
    headers,
    body: request.body,
    duplex: "half",
  };
  return auth.handler(new Request(request.url, init));
}

export { handler as GET, handler as POST };
