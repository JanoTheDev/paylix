import { cn } from "@/lib/utils";
import { explorerUrl, truncateHash } from "@/lib/format";

interface HashTextProps {
  hash: string;
  link?: "tx" | "none";
  /** Network the transaction is on. Without a known one there is no link. */
  networkKey?: string | null;
  className?: string;
}

export function HashText({
  hash,
  link = "tx",
  networkKey,
  className,
}: HashTextProps) {
  const href = link === "tx" ? explorerUrl(networkKey, "tx", hash) : null;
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
        title={hash}
        className={cls}
      >
        {truncateHash(hash)}
      </a>
    );
  }
  return (
    <span title={hash} className={cls}>
      {truncateHash(hash)}
    </span>
  );
}
