/**
 * What browsers may do with our pages. Used by next.config.ts, so it is fixed
 * when the app is built.
 */
const dev = process.env.NODE_ENV === "development";

const CONTENT_SECURITY_POLICY = Object.entries({
  "default-src": "'self'",
  // Next puts its data into inline scripts. Allowing them one by one needs a
  // new number per answer, and with it no page could be kept ready any more.
  "script-src": `'self' 'unsafe-inline'${dev ? " 'unsafe-eval'" : ""}`,
  "style-src": "'self' 'unsafe-inline'",
  // Merchants' logos and the icons of wallets come from any site.
  "img-src": "'self' https: data: blob:",
  "font-src": "'self' data: https://fonts.reown.com",
  // Wallets and the public nodes of every chain.
  "connect-src": "'self' https: wss:",
  "frame-src":
    "https://*.walletconnect.com https://*.walletconnect.org https://*.reown.com",
  "worker-src": "'self' blob:",
  "object-src": "'none'",
  "base-uri": "'self'",
  "form-action": "'self'",
  "frame-ancestors": "'none'",
})
  .map(([rule, sources]) => `${rule} ${sources}`)
  .join("; ");

/** Pages whose address alone opens them. It must never reach another site. */
const SECRET_ADDRESSES = ["/checkout", "/portal", "/i", "/r", "/invite", "/reset-password"];

export function securityHeaders() {
  return [
    {
      source: "/:path*",
      headers: [
        { key: "Content-Security-Policy", value: CONTENT_SECURITY_POLICY },
        { key: "X-Content-Type-Options", value: "nosniff" },
        // For browsers that do not know frame-ancestors.
        { key: "X-Frame-Options", value: "DENY" },
        { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
        // Browsers ignore it on plain http, so a server without TLS keeps working.
        ...(dev ? [] : [{ key: "Strict-Transport-Security", value: "max-age=31536000" }]),
      ],
    },
    // The last match wins.
    ...SECRET_ADDRESSES.map((path) => ({
      source: `${path}/:path*`,
      headers: [{ key: "Referrer-Policy", value: "same-origin" }],
    })),
  ];
}
