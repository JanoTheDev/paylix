import { auth } from "@/lib/auth";
import { CLIENT_IP_HEADER, getClientIp } from "@/lib/client-ip";
import { readBodyText } from "@/lib/request-body";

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

  // Anybody may call this, and better-auth reads a body of any size.
  const body = await readBodyText(request);
  if (!body.ok) return body.response;
  return auth.handler(
    new Request(request.url, { method: request.method, headers, body: body.text || null }),
  );
}

export { handler as GET, handler as POST };
