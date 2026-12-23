/** Where the page keeps the key of its link once that is out of the address. */
export const KEY_COOKIE = "paylix_link";

/**
 * Takes the key out of the address, because the wallet kit sends the address of
 * the page to its maker. The cookie belongs to this one page, so that loading it
 * again still opens the order. Anybody who could read it could read the address.
 */
export function hideLinkKey(key: string | null) {
  const { pathname, protocol } = window.location;
  if (key) {
    const secure = protocol === "https:" ? "; Secure" : "";
    // biome-ignore lint/suspicious/noDocumentCookie: the Cookie Store API is missing on plain http.
    document.cookie = `${KEY_COOKIE}=${encodeURIComponent(key)}; Path=${pathname}; SameSite=Lax${secure}`;
  }
  window.history.replaceState(null, "", pathname);
}
