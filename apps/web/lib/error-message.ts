/**
 * The text to show for a failed request. Takes the parsed body of an API answer
 * (`{ error: { code, message } }`), or whatever was thrown. Never returns an
 * object: React cannot render one and would replace the whole page.
 */
export function errorMessage(source: unknown, fallback: string): string {
  // fetch() throws a TypeError when no answer came at all.
  if (source instanceof TypeError) {
    return "Could not reach the server. Check your connection and try again.";
  }
  // The answer was no JSON, such as the error page of a proxy.
  if (source instanceof SyntaxError) return fallback;
  if (typeof source === "string") return source || fallback;
  if (typeof source !== "object" || source === null) return fallback;
  if ("error" in source) return errorMessage(source.error, fallback);
  if ("message" in source && typeof source.message === "string") {
    return source.message || fallback;
  }
  return fallback;
}
