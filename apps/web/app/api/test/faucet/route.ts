import { NextResponse } from "next/server";
import { authenticateApiKey } from "@/lib/api-auth";
import { apiError } from "@/lib/api-error";
import { faucetSchema } from "@/lib/api-schemas/faucet";
import { resolveDeploymentForMode } from "@/lib/deployment";
import { mintWithinLimits } from "@/lib/faucet";
import { withIdempotency } from "@/lib/idempotency";
import { queryErrorText } from "@/lib/query-error";
import { checkRateLimitAsync } from "@/lib/rate-limit";
import { clientIpKey } from "../../_shared/client-ip";
import { parseJsonBody, parseWith } from "../../_shared/http";
import { baseUnitsPerCentFor } from "../../_shared/token-scale";

export async function POST(request: Request) {
  // Secret keys only. `undefined` here accepted `pk_test_` keys, which are
  // by definition embeddable in client-side code — any visitor to a
  // merchant's checkout page could extract one and drain the org's faucet
  // allocation. Every other key-authenticated route passes "secret".
  const auth = await authenticateApiKey(request, "secret", {
    key: "faucet",
    perMinute: 10,
  });
  if (auth?.rateLimitResponse) return auth.rateLimitResponse;
  if (!auth) return apiError("unauthorized", "Invalid or missing API key", 401);

  // Per-IP limit on top of the per-key one, so a leaked key can't be
  // fanned out across machines to exhaust the global window cap.
  const ipLimit = await checkRateLimitAsync(`faucet-ip:${clientIpKey(request)}`, 10, 60_000);
  if (!ipLimit.ok) {
    return apiError(
      "rate_limited",
      `Too many faucet requests. Retry in ${Math.ceil((ipLimit.retryAfterMs ?? 0) / 1000)}s`,
      429,
    );
  }

  if (auth.livemode) {
    return apiError(
      "live_mode_not_supported",
      "The faucet is only available in test mode. Use an sk_test_ key.",
      400,
    );
  }

  const { organizationId } = auth;
  const response = await withIdempotency(request, { organizationId, livemode: false }, (rawBody) =>
    mint(rawBody, organizationId),
  );
  for (const [name, value] of Object.entries(auth.rateLimitHeaders)) {
    response.headers.set(name, value);
  }
  return response;
}

async function mint(rawBody: string, organizationId: string): Promise<Response> {
  const body = parseJsonBody(rawBody);
  if (!body.ok) return body.response;
  const parsed = parseWith(faucetSchema, body.data);
  if (!parsed.ok) return parsed.response;
  const { address, amount = 1000 } = parsed.data;

  const unavailable = (error: unknown) => {
    console.error("[Faucet] failed:", queryErrorText(error));
    return apiError("faucet_unavailable", "Test tokens are not available right now", 503);
  };
  let deployment: ReturnType<typeof resolveDeploymentForMode>;
  try {
    deployment = resolveDeploymentForMode(false);
  } catch (error) {
    return unavailable(error);
  }

  const unitsPerCent = baseUnitsPerCentFor(deployment.networkKey, "USDC");
  if (unitsPerCent === null) {
    return apiError(
      "unsupported_token",
      `USDC is not registered on ${deployment.networkKey}; cannot size a faucet mint.`,
      409,
    );
  }

  let minted: Awaited<ReturnType<typeof mintWithinLimits>>;
  try {
    minted = await mintWithinLimits(deployment, address, BigInt(amount) * 100n * unitsPerCent, {
      source: "sdk",
      organizationId,
    });
  } catch (error) {
    return unavailable(error);
  }
  if (!minted.ok) return apiError(minted.code, minted.reason, 429);

  return NextResponse.json({ success: true, txHash: minted.txHash, amountMinted: amount });
}
