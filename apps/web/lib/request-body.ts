import type { NextResponse } from "next/server";
import { apiError } from "./api-error";

/** Far above any real request; stops one caller from filling the memory. */
export const MAX_BODY_BYTES = 256 * 1024;

/** Reads the body as text and stops as soon as it is over the limit. */
export async function readBodyText(
  request: Request,
): Promise<{ ok: true; text: string } | { ok: false; response: NextResponse }> {
  const reader = request.body?.getReader();
  if (!reader) return { ok: true, text: "" };

  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > MAX_BODY_BYTES) {
      await reader.cancel();
      return {
        ok: false,
        response: apiError(
          "body_too_large",
          `Request body must be ${MAX_BODY_BYTES / 1024} KB or smaller.`,
          413,
        ),
      };
    }
    chunks.push(value);
  }
  return { ok: true, text: Buffer.concat(chunks).toString("utf8") };
}
