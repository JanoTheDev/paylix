import { errorMessage } from "./error-message";

/**
 * Sends a change to our own API and gives its answer. Throws the server's
 * words when it refuses, for a toast, a form or a ConfirmDialog to show.
 */
export async function send<T = unknown>(
  method: "POST" | "PATCH" | "DELETE",
  url: string,
  body?: unknown,
): Promise<T> {
  const res = await fetch(url, {
    method,
    ...(body === undefined
      ? {}
      : { headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }),
  });
  const answer = await res.json().catch(() => null);
  if (!res.ok) {
    throw Object.assign(new Error(errorMessage(answer, "That did not work. Please try again.")), {
      code: answer?.error?.code,
    });
  }
  return answer as T;
}
