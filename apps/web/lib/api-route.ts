import { apiError } from "./api-error";
import { type Caller, type OrgRole, resolveCaller } from "./require-active-org";

/**
 * A route handler that knows who is calling. Refuses everybody else, and puts
 * the key's rate limit on every answer.
 *
 *   export const GET = apiRoute<{ id: string }>({ allowKey: true }, async (request, caller, { id }) => ...)
 */
export function apiRoute<P = Record<string, never>>(
  options: { allowKey?: boolean; roles?: readonly OrgRole[] },
  handler: (request: Request, caller: Caller, params: P) => Promise<Response>,
) {
  return async (request: Request, context: { params: Promise<P> }): Promise<Response> => {
    const caller = await resolveCaller(options);
    if (!caller.ok) return caller.response;
    const params = await context.params;
    const response =
      refuseNul(request, params as Record<string, string> | undefined) ??
      (await handler(request, caller, params));
    for (const [name, value] of Object.entries(caller.rateLimitHeaders)) {
      response.headers.set(name, value);
    }
    return response;
  };
}

/** Postgres cannot take a NUL, so no id has one and no filter can match one. */
function refuseNul(
  request: Request,
  // Undefined on a route without an id, whatever Next's types say.
  params: Record<string, string> | undefined,
): Response | null {
  if (Object.values(params ?? {}).some((value) => value.includes("\0"))) {
    return apiError("not_found", "Not found", 404);
  }
  if (new URL(request.url).search.includes("%00")) {
    return apiError("validation_failed", "The query holds a character that is not allowed");
  }
  return null;
}
