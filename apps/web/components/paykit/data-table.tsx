"use client";

import {
  type ColumnDef,
  type ColumnDefTemplate,
  type SortingState,
  getCoreRowModel,
  getSortedRowModel,
  useReactTable,
} from "@tanstack/react-table";
import { ArrowDown, ArrowUp, ArrowUpDown } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { Button } from "@/components/ui/button";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { ScrollArea, ScrollBar } from "@/components/ui/scroll-area";
import { cn } from "@/lib/utils";
import { type MouseEvent, type ReactNode, useState } from "react";

export interface DataTableProps<TData> {
  /** With clickable rows the first cell becomes the link or button: keep links out of it. */
  columns: ColumnDef<TData, unknown>[];
  data: TData[];
  emptyState: ReactNode;
  getRowHref?: (row: TData) => string;
  onRowClick?: (row: TData) => void;
  /** Addresses of the neighbouring pages when `data` is one page of a longer list. */
  paging?: { olderHref?: string | null; newestHref?: string | null };
}

const ROW_ACTION =
  "-mx-1 rounded-sm px-1 text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring";

// Not flexRender: it makes a component of the function, and views make new
// functions at every render, so an open dialog in a cell would close each time.
function draw<TContext extends object>(
  part: ColumnDefTemplate<TContext> | undefined,
  context: TContext,
): ReactNode {
  return typeof part === "function" ? part(context) : part;
}

export function DataTable<TData>({
  columns,
  data,
  emptyState,
  getRowHref,
  onRowClick,
  paging,
}: DataTableProps<TData>) {
  const router = useRouter();
  const [sorting, setSorting] = useState<SortingState>([]);
  const paged = Boolean(paging?.olderHref || paging?.newestHref);
  const table = useReactTable({
    data,
    columns,
    // What is open in a row stays with its item when a new row comes in above.
    getRowId: (row, index) => (row as { id?: string }).id ?? String(index),
    state: { sorting: paged ? [] : sorting },
    onSortingChange: setSorting,
    // Sorting one page would pass for sorting the whole list.
    enableSorting: !paged,
    getCoreRowModel: getCoreRowModel(),
    getSortedRowModel: getSortedRowModel(),
  });

  const pager = paged && (
    <nav aria-label="Pages" className="flex justify-end gap-2">
      {paging?.newestHref && (
        <Button variant="outline" size="sm" asChild>
          <Link href={paging.newestHref}>Back to newest</Link>
        </Button>
      )}
      {paging?.olderHref && (
        <Button variant="outline" size="sm" asChild>
          <Link href={paging.olderHref}>Older</Link>
        </Button>
      )}
    </nav>
  );

  if (data.length === 0) {
    return (
      <div className="flex flex-col gap-3">
        <div className="rounded-lg border border-border bg-surface-1">
          {emptyState}
        </div>
        {pager}
      </div>
    );
  }

  const rowClickable = Boolean(getRowHref || onRowClick);

  function handleRowClick(event: MouseEvent<HTMLElement>, row: TData) {
    const target = event.target as Element;
    // Buttons and links in the row act for themselves, and so does a menu
    // that opened from it: its clicks arrive here although it is elsewhere.
    if (!event.currentTarget.contains(target) || target.closest("a, button, input")) return;
    if (getRowHref) router.push(getRowHref(row));
    else onRowClick?.(row);
  }

  // The keyboard's way into a clickable row.
  function rowAction(row: TData, content: ReactNode) {
    if (getRowHref) {
      return (
        <Link href={getRowHref(row)} className={ROW_ACTION}>
          {content}
        </Link>
      );
    }
    return (
      <button
        type="button"
        onClick={() => onRowClick?.(row)}
        className={cn(ROW_ACTION, "cursor-pointer")}
      >
        {content}
      </button>
    );
  }

  return (
    <div className="flex flex-col gap-3">
      <ScrollArea className="rounded-lg border border-border bg-surface-1">
        <Table>
          <TableHeader>
            {table.getHeaderGroups().map((group) => (
              <TableRow
                key={group.id}
                className="border-border hover:bg-transparent"
              >
                {group.headers.map((header) => {
                  const label = header.isPlaceholder
                    ? null
                    : draw(
                        header.column.columnDef.header,
                        header.getContext(),
                      );
                  const sorted = header.column.getIsSorted();
                  const SortIcon =
                    sorted === "asc" ? ArrowUp : sorted === "desc" ? ArrowDown : ArrowUpDown;
                  return (
                    <TableHead
                      key={header.id}
                      aria-sort={
                        sorted === "asc"
                          ? "ascending"
                          : sorted === "desc"
                            ? "descending"
                            : undefined
                      }
                      className="h-10 px-4 text-xs font-medium uppercase tracking-wider text-foreground-dim"
                    >
                      {header.column.getCanSort() ? (
                        <button
                          type="button"
                          onClick={header.column.getToggleSortingHandler()}
                          className="group/sort flex w-full items-center gap-1 rounded-sm text-left uppercase tracking-wider transition-colors hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                        >
                          <span className="flex-1">{label}</span>
                          <SortIcon
                            aria-hidden="true"
                            className={cn(
                              "h-3 w-3 shrink-0",
                              !sorted &&
                                "opacity-0 group-hover/sort:opacity-100 group-focus-visible/sort:opacity-100",
                            )}
                          />
                        </button>
                      ) : (
                        label
                      )}
                    </TableHead>
                  );
                })}
              </TableRow>
            ))}
          </TableHeader>
          <TableBody>
            {table.getRowModel().rows.map((row) => (
              <TableRow
                key={row.id}
                className={cn(
                  "border-border transition-colors",
                  rowClickable && "cursor-pointer hover:bg-surface-2",
                )}
                onClick={
                  rowClickable ? (e) => handleRowClick(e, row.original) : undefined
                }
              >
                {row.getVisibleCells().map((cell, i) => {
                  const content = draw(
                    cell.column.columnDef.cell,
                    cell.getContext(),
                  );
                  return (
                    <TableCell
                      key={cell.id}
                      className="h-[52px] px-4 py-3.5 text-sm"
                    >
                      {rowClickable && i === 0
                        ? rowAction(row.original, content)
                        : content}
                    </TableCell>
                  );
                })}
              </TableRow>
            ))}
          </TableBody>
        </Table>
        <ScrollBar orientation="horizontal" />
      </ScrollArea>
      {pager}
    </div>
  );
}
