import { NextResponse } from "next/server";
import { db } from "@/lib/db";
import { checkoutSessions } from "@paylix/db/schema";
import { eq } from "drizzle-orm";
import { z } from "zod";
import { apiError } from "@/lib/api-error";
import { resolveDeploymentForMode } from "@/lib/deployment";
import { mintWithinLimits } from "@/lib/faucet";
import { PER_MINT_MAX_WEI } from "@/lib/faucet-limits";
import { queryErrorText } from "@/lib/query-error";
import { checkRateLimitAsync } from "@/lib/rate-limit";
import { clientIpKey } from "../../../_shared/client-ip";
import { readJsonBody, parseWith } from "../../../_shared/http";
import { isUuid } from "../../../_shared/pagination";

const fundSchema = z.object({
  address: z
    .string()
    .trim()
    .regex(/^0x[0-9a-fA-F]{40}$/, "address must be a valid Ethereum address"),
});

const faucetDown = () =>
  apiError("faucet_unavailable", "Test tokens are not available right now", 503);

/**
 * Test-mode faucet reachable from the checkout page.
 *
 * The only gate used to be "a test-mode session with this id exists", so
 * anyone holding any test session id could mint to arbitrary addresses until
 * the global window cap tripped — a denial of service against every other
 * tester. Now: an IP + session rate limit, and the mint is attributed to the
 * session's organization so per-org accounting works.
 */
export async function POST(
  request: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  const { id } = await params;
  if (!isUuid(id)) return apiError("not_found", "Checkout session not found", 404);

  const ip = clientIpKey(request);
  const ipLimit = await checkRateLimitAsync(`fund-wallet:${ip}`, 5, 60_000);
  if (!ipLimit.ok) {
    return apiError(
      "rate_limited",
      `Too many faucet requests. Retry in ${Math.ceil((ipLimit.retryAfterMs ?? 0) / 1000)}s`,
      429,
    );
  }
  const sessionLimit = await checkRateLimitAsync(
    `fund-wallet-session:${id}`,
    3,
    60_000,
  );
  if (!sessionLimit.ok) {
    return apiError(
      "rate_limited",
      `Too many faucet requests for this checkout. Retry in ${Math.ceil((sessionLimit.retryAfterMs ?? 0) / 1000)}s`,
      429,
    );
  }

  const [session] = await db
    .select({
      id: checkoutSessions.id,
      livemode: checkoutSessions.livemode,
      organizationId: checkoutSessions.organizationId,
    })
    .from(checkoutSessions)
    .where(eq(checkoutSessions.id, id))
    .limit(1);

  if (!session) {
    return apiError("not_found", "Checkout session not found", 404);
  }

  if (session.livemode) {
    return apiError(
      "live_mode_not_supported",
      "The faucet is only available for test-mode checkout sessions",
      400,
    );
  }

  const body = await readJsonBody(request);
  if (!body.ok) return body.response;
  const parsed = parseWith(fundSchema, body.data);
  if (!parsed.ok) return parsed.response;

  let deployment: ReturnType<typeof resolveDeploymentForMode>;
  try {
    deployment = resolveDeploymentForMode(false);
  } catch (error) {
    console.error("[FundWallet] no test network on this server:", error);
    return faucetDown();
  }

  let mint: Awaited<ReturnType<typeof mintWithinLimits>>;
  try {
    mint = await mintWithinLimits(deployment, parsed.data.address, PER_MINT_MAX_WEI, {
      source: "checkout",
      organizationId: session.organizationId,
      checkoutSessionId: session.id,
    });
  } catch (error) {
    console.error("[FundWallet] mint failed:", queryErrorText(error));
    return faucetDown();
  }
  if (!mint.ok) return apiError(mint.code, mint.reason, 429);

  return NextResponse.json({
    success: true,
    txHash: mint.txHash,
    amountMinted: 1000,
  });
}
