import { Skeleton } from "@/components/ui/skeleton";

export default function CheckoutLoading() {
  return (
    <div
      role="status"
      aria-label="Loading checkout"
      className="grid w-full max-w-[720px] grid-cols-1 rounded-xl border border-border bg-surface-1 lg:grid-cols-2"
    >
      <div className="p-6 sm:p-8 lg:border-r lg:border-border">
        <Skeleton className="h-6 w-48" />
        <Skeleton className="mt-3 h-4 w-56" />
        <Skeleton className="mt-6 h-9 w-40" />
      </div>
      <div className="border-t border-border p-6 sm:p-8 lg:border-t-0">
        <Skeleton className="h-11 w-full" />
        <Skeleton className="mx-auto mt-3 h-3 w-40" />
      </div>
    </div>
  );
}
