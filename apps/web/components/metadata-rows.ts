export type Row = { id: string; key: string; value: string };

let lastId = 0;
export const blankRow = (): Row => ({ id: String(++lastId), key: "", value: "" });

export function toRows(value: Record<string, string>): Row[] {
  const rows = Object.entries(value).map(([key, v]) => ({ ...blankRow(), key, value: v }));
  return rows.length > 0 ? rows : [blankRow()];
}

export function toObject(rows: Row[]): Record<string, string> {
  return Object.fromEntries(
    rows.filter((r) => r.key.trim()).map((r) => [r.key.trim(), r.value]),
  );
}

/** Do the rows on screen already say what `value` says? Key order is not kept by the database. */
export function sameMetadata(rows: Row[], value: Record<string, string>): boolean {
  const mine = toObject(rows);
  const keys = Object.keys(value);
  return (
    keys.length === Object.keys(mine).length &&
    keys.every((k) => Object.hasOwn(mine, k) && mine[k] === value[k])
  );
}
