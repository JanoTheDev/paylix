import { randomBytes } from "node:crypto";
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { NextResponse } from "next/server";
import { apiError } from "@/lib/api-error";
import { logoDir, sniffLogo } from "@/lib/logos";
import { checkRateLimitAsync } from "@/lib/rate-limit";
import { resolveActiveOrg } from "@/lib/require-active-org";
import { requireRole } from "../../_shared/roles";

/**
 * Merchant logo upload.
 *
 * `image/svg+xml` is deliberately NOT accepted. SVG is an active document
 * format: a file containing `<script>` executes with this app's origin when
 * loaded directly from `/uploads/logos/...`, and the resulting URL is stored
 * on `merchantProfiles.logoUrl` and rendered on invoices — stored XSS.
 * Re-enabling it requires either DOMPurify sanitisation or serving uploads
 * from a separate origin with `Content-Disposition: attachment`.
 *
 * The extension is chosen from sniffed magic bytes, not from `file.type` —
 * that header is supplied by the client's multipart body and is attacker-
 * controlled.
 */

const MAX_BYTES = 512 * 1024;

export async function POST(request: Request) {
  const ctx = await resolveActiveOrg();
  if (!ctx.ok) return ctx.response;
  // The logo is on every invoice of the team.
  const role = await requireRole(ctx);
  if (!role.ok) return role.response;

  // Per-user limit: without one, any authenticated user could fill the disk
  // 512 KB at a time.
  const rl = await checkRateLimitAsync(`upload-logo:${ctx.userId}`, 10, 60_000);
  if (!rl.ok) {
    const retryAfter = String(Math.ceil((rl.retryAfterMs ?? 0) / 1000));
    return NextResponse.json(
      {
        error: {
          code: "rate_limited",
          message: `Too many uploads. Retry in ${retryAfter}s`,
        },
      },
      { status: 429, headers: { "Retry-After": retryAfter } },
    );
  }

  // Before the body is read into memory. Browsers always send the length.
  const length = Number(request.headers.get("content-length") ?? Number.NaN);
  if (!(length <= MAX_BYTES + 10_000)) {
    return apiError("file_too_large", "File too large (max 512KB)", 413);
  }

  let form: FormData;
  try {
    form = await request.formData();
  } catch {
    return apiError("invalid_body", "Expected a multipart/form-data body", 400);
  }

  const file = form.get("file");
  if (!(file instanceof File)) {
    return apiError("missing_file", "No file provided", 400);
  }
  const bytes = new Uint8Array(await file.arrayBuffer());
  if (bytes.byteLength > MAX_BYTES) {
    return apiError("file_too_large", "File too large (max 512KB)", 413);
  }

  const format = sniffLogo(bytes);
  if (!format) {
    return apiError(
      "unsupported_file_type",
      "Unsupported file type. Upload a PNG, JPEG or WebP image.",
      415,
    );
  }

  const name = `${randomBytes(16).toString("hex")}.${format.ext}`;
  try {
    await mkdir(logoDir(), { recursive: true });
    await writeFile(path.join(logoDir(), name), bytes);
  } catch (err) {
    console.error("[logo] could not save:", err instanceof Error ? err.message : "unknown error");
    return apiError(
      "storage_unavailable",
      "This server could not save the logo. Ask its operator to check the uploads folder.",
      503,
    );
  }
  return NextResponse.json({ url: `/uploads/logos/${name}`, contentType: format.mime });
}
