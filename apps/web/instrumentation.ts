import { serverEnvProblems } from "./lib/server-env";

/** Next runs this once when the server starts, before the first request. */
export function register() {
  if (process.env.NODE_ENV !== "production" || process.env.NEXT_RUNTIME !== "nodejs") return;
  const problems = serverEnvProblems();
  if (problems.length === 0) return;
  console.error(`Paylix cannot start:\n${problems.map((p) => `  - ${p}`).join("\n")}`);
  // Next would log an error thrown here and go on serving.
  process.exit(1);
}

/** Next logs the error itself; this ties it to the id the caller was given. */
export function onRequestError(
  _error: unknown,
  request: { path: string; method: string; headers: Record<string, string | string[] | undefined> },
) {
  const id = request.headers["x-request-id"];
  // Without the query: it can hold the secret of a checkout or a portal.
  if (id) console.error(`[request ${id}] failed: ${request.method} ${request.path.split("?")[0]}`);
}
