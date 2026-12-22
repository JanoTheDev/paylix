import { Skeleton } from "@/components/ui/skeleton";

export default function BillLoading() {
  return (
    <div
      role="status"
      aria-label="Loading bill"
      className="w-full max-w-[560px] rounded-xl border border-border bg-surface-1 p-6 sm:p-8"
    >
      <Skeleton className="h-4 w-32" />
      <Skeleton className="mt-3 h-9 w-48" />
      <Skeleton className="mt-8 h-4 w-full" />
      <Skeleton className="mt-3 h-4 w-full" />
      <Skeleton className="mt-8 h-11 w-full" />
    </div>
  );
}
