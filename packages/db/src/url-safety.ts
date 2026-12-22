import { lookup as dnsLookup, type LookupAddress } from "node:dns";
import { BlockList, isIP, type LookupFunction } from "node:net";

/**
 * Keeps merchant-supplied webhook addresses away from our own network.
 *
 * `validateWebhookUrl` answers when an address is registered. The sender uses
 * `checkWebhookUrl` plus `guardedLookup`: the addresses that were checked are
 * the ones the socket connects to, so DNS cannot change in between.
 */

const blockedV4 = new BlockList();
for (const [network, prefix] of [
  ["0.0.0.0", 8], // "this network"
  ["10.0.0.0", 8],
  ["100.64.0.0", 10], // CGNAT
  ["127.0.0.0", 8],
  ["169.254.0.0", 16], // link-local, cloud metadata
  ["172.16.0.0", 12],
  ["192.0.0.0", 24], // IETF protocol assignments
  ["192.0.2.0", 24], // documentation
  ["192.88.99.0", 24], // 6to4 relays
  ["192.168.0.0", 16],
  ["198.18.0.0", 15], // benchmarking
  ["198.51.100.0", 24], // documentation
  ["203.0.113.0", 24], // documentation
  ["224.0.0.0", 4], // multicast
  ["240.0.0.0", 4], // reserved, broadcast
] as const) {
  blockedV4.addSubnet(network, prefix, "ipv4");
}

// Only global unicast is public. Everything outside it is refused, which covers
// loopback, link-local, unique-local, multicast, IPv4-mapped and NAT64 forms.
const publicV6 = new BlockList();
publicV6.addSubnet("2000::", 3, "ipv6");
const blockedV6 = new BlockList();
for (const [network, prefix] of [
  ["2001::", 23], // IETF protocol assignments, Teredo
  ["2001:db8::", 32], // documentation
  ["2002::", 16], // 6to4, carries an IPv4 address
  ["3fff::", 20], // documentation
] as const) {
  blockedV6.addSubnet(network, prefix, "ipv6");
}

export function isBlockedIp(ip: string): boolean {
  const address = ip.split("%")[0];
  switch (isIP(address)) {
    case 4:
      return blockedV4.check(address, "ipv4");
    case 6:
      return !publicV6.check(address, "ipv6") || blockedV6.check(address, "ipv6");
    default:
      return true;
  }
}

/** For local work and tests only: allows http and private addresses. */
function privateUrlsAllowed(): boolean {
  return process.env.WEBHOOK_ALLOW_PRIVATE_URLS === "true";
}

/** Everything that can be said about the address without asking DNS. */
export function checkWebhookUrl(url: string): string | null {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return "Invalid URL";
  }
  if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
    return "Only http/https allowed";
  }
  if (parsed.username || parsed.password) {
    return "Credentials in webhook URL are not allowed";
  }
  if (privateUrlsAllowed()) return null;
  if (parsed.protocol !== "https:") return "HTTPS required";

  // A socket never looks up a literal address, so it has to be checked here.
  const host = parsed.hostname.replace(/^\[|\]$/g, "");
  if (isIP(host) && isBlockedIp(host)) {
    return "Private/internal IPs not allowed";
  }
  return null;
}

export class BlockedAddressError extends Error {
  readonly code = "EBLOCKED";
  constructor() {
    super("Private/internal IPs not allowed");
  }
}

/** `lookup` for `http(s).request`: fails when any answer is not public. */
export const guardedLookup: LookupFunction = (hostname, options, callback) => {
  dnsLookup(hostname, { ...options, all: true }, (err, found) => {
    const addresses = found as LookupAddress[] | undefined;
    if (err || !addresses?.length) {
      callback(err ?? new Error("Could not resolve hostname"), "", 0);
    } else if (!privateUrlsAllowed() && addresses.some((a) => isBlockedIp(a.address))) {
      callback(new BlockedAddressError(), "", 0);
    } else if (options.all) {
      callback(null, addresses);
    } else {
      callback(null, addresses[0].address, addresses[0].family);
    }
  });
};

/** A reason to refuse the address, or null when it can be registered. */
export async function validateWebhookUrl(url: string): Promise<string | null> {
  const error = checkWebhookUrl(url);
  if (error) return error;
  const host = new URL(url).hostname.replace(/^\[|\]$/g, "");
  if (isIP(host)) return null;
  return new Promise((resolve) => {
    guardedLookup(host, { all: true }, (err) => {
      if (!err) resolve(null);
      else resolve(err instanceof BlockedAddressError ? err.message : "Could not resolve hostname");
    });
  });
}
