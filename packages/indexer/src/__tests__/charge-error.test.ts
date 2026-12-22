import { describe, expect, it } from "vitest";
import {
  createPublicClient,
  custom,
  encodeErrorResult,
  http,
  parseAbi,
  type EIP1193RequestFn,
  type Hex,
} from "viem";
import { base } from "viem/chains";
import { classifyChargeFailure } from "../charge-error";
import { classifyTrialConversionError } from "../trial-error-classifier";
import { isRateLimitError } from "../rpc-retry";
import { SUBSCRIPTION_MANAGER_ABI, TOKEN_ERRORS_ABI } from "../subscription-abi";

/** The errors viem really makes, not hand-written strings. */
async function failure(request: EIP1193RequestFn | string, address: Hex = `0x${"429".repeat(13)}0`) {
  const transport =
    typeof request === "string"
      ? http(request, { retryCount: 0, timeout: 500 })
      : custom({ request }, { retryCount: 0 });
  try {
    await createPublicClient({ chain: base, transport }).simulateContract({
      address,
      abi: [...SUBSCRIPTION_MANAGER_ABI, ...TOKEN_ERRORS_ABI],
      functionName: "chargeSubscription",
      args: [1n],
      nonce: 5,
    } as never);
  } catch (err) {
    return err;
  }
  throw new Error("expected the call to fail");
}

const answer = (code: number, message: string, data?: Hex) =>
  failure((async () => {
    throw Object.assign(new Error(message), { code, message, data });
  }) as EIP1193RequestFn);
const revert = (reason: string) =>
  answer(
    3,
    `execution reverted: ${reason}`,
    encodeErrorResult({ abi: parseAbi(["error Error(string)"]), args: [reason] }),
  );
const custom4 = (abi: string, args: unknown[] = []) =>
  answer(3, "execution reverted", encodeErrorResult({ abi: parseAbi([abi] as never), args } as never));

describe("whose fault a failed charge is", () => {
  it.each(["Blacklistable: account is blacklisted", "Pausable: paused", "account is frozen"])(
    "the token says no: %s",
    async (reason) => {
      expect(classifyChargeFailure(await revert(reason))).toBe("token_blocked");
    },
  );
  it("the token says no with an error of its own", async () => {
    expect(classifyChargeFailure(await custom4("error AccountFrozen()"))).toBe("token_blocked");
  });
  it.each(["Not authorized to charge", "Not due yet", "Not active", "gas required exceeds allowance (0)"])(
    "ours: %s",
    async (reason) => {
      expect(classifyChargeFailure(await revert(reason))).toBe("ours");
    },
  );
  it("ours: paused contract, dead server, server error, database", async () => {
    expect(classifyChargeFailure(await custom4("error EnforcedPause()"))).toBe("ours");
    expect(classifyChargeFailure(await failure("http://127.0.0.1:1/secret-key"))).toBe("ours");
    // viem gives an internal error of the server the same class as a revert.
    expect(classifyChargeFailure(await answer(-32603, "Internal error: blocked"))).toBe("ours");
    expect(classifyChargeFailure(new Error("update … set nonce, account is blacklisted"))).toBe("ours");
    expect(classifyChargeFailure(undefined)).toBe("ours");
  });
});

describe("why a trial did not convert", () => {
  it.each([
    ["ERC20: transfer amount exceeds balance", "insufficient_balance"],
    ["ERC20: insufficient allowance", "allowance_revoked"],
    ["ERC20: transfer amount exceeds allowance", "allowance_revoked"],
    ["Intent expired", "permit_expired"],
    ["Invalid intent signature", "nonce_drift"],
    ["Intent nonce used", "nonce_drift"],
    ["Bad intent signature length", "intent_schema_outdated"],
    ["Blacklistable: account is blacklisted", "unknown"],
    ["Only relayer", "ours"],
    ["Fee above signed max", "ours"],
    ["Token not accepted", "ours"],
  ])("%s: %s", async (reason, expected) => {
    expect(classifyTrialConversionError(await revert(reason))).toBe(expected);
  });
  it("reads the errors newer tokens use", async () => {
    const who = `0x${"11".repeat(20)}`;
    expect(
      classifyTrialConversionError(
        await custom4("error ERC20InsufficientBalance(address sender, uint256 balance, uint256 needed)", [who, 0n, 1n]),
      ),
    ).toBe("insufficient_balance");
  });
  it("does not read the word nonce in the request of a dead server", async () => {
    expect(classifyTrialConversionError(await failure("http://127.0.0.1:1"))).toBe("ours");
  });
});

describe("isRateLimitError", () => {
  it("knows a limit from an address that contains 429", async () => {
    expect(isRateLimitError(await answer(-32005, "too many requests"))).toBe(true);
    expect(isRateLimitError(await revert("Not active"))).toBe(false);
    // Needs a smaller range, not patience.
    expect(isRateLimitError(await answer(-32005, "query exceeded limit of 10000 results"))).toBe(false);
  });
});
