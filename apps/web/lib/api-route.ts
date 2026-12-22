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
    const response = await handler(request, caller, await context.params);
    for (const [name, value] of Object.entries(caller.rateLimitHeaders)) {
      response.headers.set(name, value);
    }
    return response;
  };
}
