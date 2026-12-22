import { errorMessage } from "@/lib/error-message";

/** Its text may be shown as it is. */
export class PortalError extends Error {}

/** Calls a portal route and answers its JSON, or throws a PortalError. */
export async function portalFetch<T = unknown>(
  path: string,
  body?: Record<string, unknown>,
  method = "POST",
): Promise<T> {
  const response = await fetch(`/api/portal/${path}`, {
    ...(body && {
      method,
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    }),
  });
  const answer = await response.json().catch(() => null);
  if (!response.ok) {
    throw new PortalError(errorMessage(answer, "That did not work. Please try again."));
  }
  return answer as T;
}
