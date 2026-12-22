/**
 * True for http and https only. `new URL()` and zod's `.url()` also accept
 * `javascript:`, which would run on our own domain when a buyer is redirected.
 */
export function isHttpUrl(value: string): boolean {
  try {
    return ["http:", "https:"].includes(new URL(value).protocol);
  } catch {
    return false;
  }
}
