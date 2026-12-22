import { type CsvCell, toCsvLine } from "./csv";

export const CSV_MAX_ROWS = 50_000;
const BATCH = 5_000;

/**
 * A file written while it is read, so its length has no limit. `read` gives the
 * next `limit` rows after `last`; fewer mean the end.
 */
export function csvStream<Row>(
  filename: string,
  header: string[],
  read: (last: Row | null, limit: number) => Promise<Row[]>,
  cells: (row: Row) => CsvCell[],
): Response {
  async function* lines() {
    yield toCsvLine(header);
    let last: Row | null = null;
    for (;;) {
      const rows: Row[] = await read(last, BATCH);
      if (rows.length > 0) yield rows.map((row) => toCsvLine(cells(row))).join("");
      if (rows.length < BATCH) return;
      last = rows[rows.length - 1];
    }
  }
  const reader = lines();
  const encoder = new TextEncoder();
  const body = new ReadableStream<Uint8Array>({
    async pull(controller) {
      try {
        const { value, done } = await reader.next();
        if (done) controller.close();
        else controller.enqueue(encoder.encode(value));
      } catch (err) {
        // Breaks the download off, so half a file is never taken for a whole one.
        console.error(`[export] ${filename}:`, err);
        controller.error(new Error("export failed"));
      }
    },
    cancel: () => void reader.return(undefined),
  });
  return new Response(body, {
    headers: {
      "Content-Type": "text/csv; charset=utf-8",
      "Content-Disposition": `attachment; filename="${filename}"`,
      "Cache-Control": "no-store",
    },
  });
}

export function csvResponse(
  body: string,
  filename: string,
  count: number,
): Response {
  const headers: Record<string, string> = {
    "Content-Type": "text/csv; charset=utf-8",
    "Content-Disposition": `attachment; filename="${filename}"`,
    "X-Paylix-Row-Count": String(count),
  };
  if (count >= CSV_MAX_ROWS) {
    headers["X-Paylix-Truncated"] = "true";
  }
  return new Response(body, { headers });
}

export function csvFilename(resource: string, livemode: boolean): string {
  const stamp = new Date().toISOString().slice(0, 10);
  const mode = livemode ? "live" : "test";
  return `paylix-${resource}-${mode}-${stamp}.csv`;
}
