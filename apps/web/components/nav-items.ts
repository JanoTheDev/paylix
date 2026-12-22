import {
  Ban,
  CreditCard,
  FileText,
  Key,
  LayoutDashboard,
  LineChart,
  Link2,
  Package,
  Receipt,
  RotateCcw,
  Settings,
  Shield,
  Tag,
  UserCircle,
  Webhook,
} from "lucide-react";

export const navItems = [
  { href: "/overview", label: "Overview", icon: LayoutDashboard },
  { href: "/analytics", label: "Analytics", icon: LineChart },
  { href: "/products", label: "Products", icon: Package },
  { href: "/payments", label: "Payments", icon: CreditCard },
  { href: "/payment-requests", label: "Payment Requests", icon: Receipt },
  { href: "/invoices", label: "Invoices", icon: FileText },
  { href: "/refund-requests", label: "Refund Requests", icon: RotateCcw },
  { href: "/checkout-links", label: "Checkout Links", icon: Link2 },
  { href: "/payment-links", label: "Payment Links", icon: Link2 },
  { href: "/coupons", label: "Coupons", icon: Tag },
  { href: "/customers", label: "Customers", icon: UserCircle },
  { href: "/webhooks", label: "Webhooks", icon: Webhook },
  { href: "/api-keys", label: "API Keys", icon: Key },
  { href: "/blocklist", label: "Blocklist", icon: Ban },
  { href: "/audit-log", label: "Audit Log", icon: Shield },
  { href: "/settings", label: "Settings", icon: Settings },
];

/**
 * Where to go after a switch of team or mode: the list a page belongs to. The
 * page itself may show a record the other team or mode does not have.
 */
export function sectionOf(pathname: string): string {
  const item = navItems.find(
    ({ href }) => pathname === href || pathname.startsWith(`${href}/`),
  );
  return item?.href ?? "/overview";
}
