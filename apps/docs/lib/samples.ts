import fs from "node:fs";
import path from "node:path";

/**
 * A code sample from `samples/`, where the type checker sees it. `file#name`
 * takes the lines between `// #region name` and `// #endregion`.
 */
export function readSample(ref: string): string {
  const [file, region] = ref.split("#");
  const source = fs
    .readFileSync(path.join(process.cwd(), "samples", file), "utf8")
    .replace(/\r\n/g, "\n");
  if (!region) return source.trim();

  const lines = source.split("\n");
  const start = lines.findIndex((l) => l.trim() === `// #region ${region}`);
  const end = lines.findIndex((l, i) => i > start && l.trim() === "// #endregion");
  if (start < 0 || end < 0) throw new Error(`No region "${region}" in samples/${file}`);
  const body = lines.slice(start + 1, end);
  const indent = Math.min(
    ...body.filter((l) => l.trim()).map((l) => l.length - l.trimStart().length),
  );
  return body.map((l) => l.slice(indent)).join("\n").trim();
}
