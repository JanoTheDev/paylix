/** Every page in reading order. The menus, previous/next, search and llms.txt read it. */
export interface NavItem {
  href: string;
  label: string;
}

export const NAV_GROUPS: { group: string; items: NavItem[] }[] = [
  {
    group: "Get started",
    items: [
      { href: "/", label: "What Paylix is" },
      { href: "/quickstart", label: "Quickstart" },
      { href: "/api-keys", label: "Keys and modes" },
      { href: "/supported-chains", label: "Chains and tokens" },
    ],
  },
  {
    group: "Accept payments",
    items: [
      { href: "/checkout", label: "Checkout" },
      { href: "/products", label: "Products and prices" },
      { href: "/payment-links", label: "Payment links" },
      { href: "/payment-requests", label: "Payment requests" },
      { href: "/coupons", label: "Coupons" },
      { href: "/tax", label: "Tax" },
      { href: "/refunds", label: "Refunds" },
      { href: "/invoices", label: "Invoices" },
    ],
  },
  {
    group: "Subscriptions",
    items: [
      { href: "/subscriptions", label: "How they work" },
      { href: "/free-trials", label: "Free trials" },
      { href: "/scheduled-cancellation", label: "Pause and cancel" },
      { href: "/plan-changes", label: "Change plan or wallet" },
      { href: "/failed-payments", label: "Failed payments" },
      { href: "/gift-subscriptions", label: "Gifts" },
      { href: "/customers", label: "Customers and ids" },
      { href: "/customer-portal", label: "Customer portal" },
    ],
  },
  {
    group: "Webhooks",
    items: [
      { href: "/webhooks", label: "Set up" },
      { href: "/webhook-verification", label: "Verify signatures" },
      { href: "/webhook-events", label: "Event reference" },
      { href: "/webhook-delivery", label: "Retries and duplicates" },
      { href: "/webhook-testing", label: "Test on your machine" },
    ],
  },
  {
    group: "Test and go live",
    items: [
      { href: "/test-mode", label: "Test mode and faucet" },
      { href: "/going-live", label: "Going live" },
      { href: "/troubleshooting", label: "Troubleshooting" },
    ],
  },
  {
    group: "Frameworks",
    items: [
      { href: "/frameworks", label: "Overview" },
      { href: "/frameworks/nextjs-app-router", label: "Next.js (App Router)" },
      { href: "/frameworks/nextjs-pages-router", label: "Next.js (Pages Router)" },
      { href: "/frameworks/react-vite", label: "React (Vite)" },
      { href: "/frameworks/sveltekit", label: "SvelteKit" },
      { href: "/frameworks/nuxt", label: "Nuxt" },
      { href: "/frameworks/remix", label: "Remix" },
      { href: "/frameworks/express", label: "Express and Fastify" },
    ],
  },
  {
    group: "API reference",
    items: [
      { href: "/sdk-reference", label: "Client and authentication" },
      { href: "/error-codes", label: "Errors" },
      { href: "/idempotency", label: "Idempotency and retries" },
      { href: "/pagination", label: "Paging and filters" },
      { href: "/rate-limits", label: "Rate limits" },
      { href: "/sdk-reference/checkout", label: "Checkouts" },
      { href: "/sdk-reference/subscriptions", label: "Subscriptions" },
      { href: "/sdk-reference/payments", label: "Payments and refunds" },
      { href: "/sdk-reference/customers", label: "Customers" },
      { href: "/sdk-reference/products", label: "Products" },
      { href: "/sdk-reference/payment-links", label: "Payment links" },
      { href: "/sdk-reference/payment-requests", label: "Payment requests" },
      { href: "/sdk-reference/coupons", label: "Coupons" },
      { href: "/sdk-reference/blocklist", label: "Blocklist" },
      { href: "/sdk-reference/webhooks", label: "Webhooks" },
      { href: "/sdk-reference/test", label: "Test faucet" },
    ],
  },
  {
    group: "Dashboard",
    items: [
      { href: "/team", label: "Team and roles" },
      { href: "/branding", label: "Branding" },
      { href: "/email-notifications", label: "Emails" },
      { href: "/blocklist", label: "Blocklist" },
      { href: "/analytics", label: "Analytics" },
      { href: "/csv-export", label: "CSV export" },
      { href: "/audit-logs", label: "Audit log" },
    ],
  },
  {
    group: "Operate",
    items: [
      { href: "/self-hosting", label: "Self-hosting" },
      { href: "/changelog", label: "Changelog" },
      { href: "/sdk-migration", label: "SDK migration" },
    ],
  },
];

export const PAGES: NavItem[] = NAV_GROUPS.flatMap((group) => group.items);
