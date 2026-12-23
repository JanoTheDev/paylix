import { APIError } from "better-auth/api";
import type { NextResponse } from "next/server";
import { isFresh } from "@/lib/account-rules";
import { apiError } from "@/lib/api-error";
import { auth } from "@/lib/auth";

/**
 * A borrowed or stolen session must not be enough to send the money elsewhere,
 * or to make a key or an endpoint that goes on when the session is ended.
 * Looks for `currentPassword` in the body. An API key (no session) passes.
 */
export async function confirmIdentity(
  request: Request,
  session: { session: { createdAt: Date | string } } | null,
  body: unknown,
): Promise<NextResponse | null> {
  if (!session || isFresh(session.session)) return null;
  const password = (body as { currentPassword?: unknown } | null)?.currentPassword;
  if (typeof password !== "string" || !password) {
    return apiError("password_required", "Enter your password to do this.", 403);
  }
  try {
    await auth.api.verifyPassword({ body: { password }, headers: request.headers });
    return null;
  } catch (error) {
    // lib/auth.ts counts the tries.
    return error instanceof APIError && error.status === "TOO_MANY_REQUESTS"
      ? apiError("rate_limited", error.message, 429)
      : apiError("wrong_password", "This password is not correct.", 403);
  }
}
