import { readFile } from "node:fs/promises";
import path from "node:path";
import { apiError } from "@/lib/api-error";
import { logoDir, sniffLogo } from "@/lib/logos";

/** Next serves only the public files it found when it started, so not a new logo. */
export async function GET(_request: Request, { params }: { params: Promise<{ name: string }> }) {
  const { name } = await params;
  const bytes = /^[\w-]+\.(png|jpg|webp)$/.test(name)
    ? await readFile(path.join(logoDir(), name)).catch(() => null)
    : null;
  const format = bytes && sniffLogo(bytes);
  if (!format) return apiError("not_found", "Not found", 404);
  return new Response(new Uint8Array(bytes), {
    headers: {
      "content-type": format.mime,
      "x-content-type-options": "nosniff",
      // A new logo gets a new name.
      "cache-control": "public, max-age=31536000, immutable",
    },
  });
}
