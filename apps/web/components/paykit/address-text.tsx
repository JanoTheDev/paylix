import { cn } from "@/lib/utils";
import { explorerUrl, truncateAddress } from "@/lib/format";

interface AddressTextProps {
  address: string;
  link?: boolean;
  /** Network the address is on. Without a known one there is no link. */
  networkKey?: string | null;
  className?: string;
}

export function AddressText({
  address,
  link,
  networkKey,
  className,
}: AddressTextProps) {
  const href = link ? explorerUrl(networkKey, "address", address) : null;
  const cls = cn(
    "font-mono tabular-nums text-foreground-muted",
    href && "transition-colors hover:text-primary",
    className,
  );
  if (href) {
    return (
      <a
        href={href}
        target="_blank"
        rel="noopener noreferrer"
        title={address}
        className={cls}
      >
        {truncateAddress(address)}
      </a>
    );
  }
  return (
    <span title={address} className={cls}>
      {truncateAddress(address)}
    </span>
  );
}
