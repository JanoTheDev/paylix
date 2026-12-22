/** Where login and registration came from, and where they lead. */
export type AuthSearch = Promise<{ invite?: string | string[]; email?: string | string[] }>;

export async function readAuthSearch(searchParams: AuthSearch) {
  const { invite, email } = await searchParams;
  // It becomes part of an address, so it must be nothing but an id.
  const id = typeof invite === "string" && /^[\w-]+$/.test(invite) ? invite : null;
  const address = typeof email === "string" ? email : "";
  const query = new URLSearchParams({ ...(id && { invite: id }), ...(address && { email: address }) });
  return {
    target: id ? `/invite/${id}` : "/overview",
    invited: id !== null,
    email: address,
    query: query.size > 0 ? `?${query}` : "",
  };
}
