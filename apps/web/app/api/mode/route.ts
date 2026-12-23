import { NextResponse } from "next/server";
import { cookies } from "next/headers";
import { apiError } from "@/lib/api-error";
import { resolveActiveOrg } from "@/lib/require-active-org";
import { MODE_COOKIE_NAME, SERVED_MODES } from "@/lib/request-mode";
import { readJsonBody } from "../_shared/http";

export async function POST(request: Request) {
  const ctx = await resolveActiveOrg();
  if (!ctx.ok) return ctx.response;

  const body = await readJsonBody(request);
  if (!body.ok) return body.response;

  const mode = (body.data as { mode?: unknown } | null)?.mode;
  if (mode !== "test" && mode !== "live") {
    return NextResponse.json(
      { error: { code: "invalid_mode", message: "mode must be 'test' or 'live'" } },
      { status: 400 },
    );
  }

  if (!SERVED_MODES.includes(mode)) {
    return apiError(
      "mode_unavailable",
      `This server has no ${mode} network, so it cannot switch to ${mode} mode`,
      409,
    );
  }

  const store = await cookies();
  store.set(MODE_COOKIE_NAME, mode, {
    httpOnly: true,
    sameSite: "lax",
    path: "/",
    maxAge: 60 * 60 * 24 * 365,
    secure: process.env.NODE_ENV === "production",
  });

  return NextResponse.json({ success: true, mode });
}
