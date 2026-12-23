import {
  HttpRequestError,
  InsufficientFundsError,
  ProviderDisconnectedError,
  ResourceUnavailableRpcError,
  SwitchChainError,
  UserRejectedRequestError,
  WaitForTransactionReceiptTimeoutError,
} from "viem";
import { describe, expect, it } from "vitest";
import { CheckoutError } from "./sign-checkout";
import type { CheckoutNetwork } from "./types";
import { describeWalletError } from "./wallet-errors";

const network = { name: "Base", gasSymbol: "ETH" } as CheckoutNetwork;
const cause = new Error("Request Arguments: from: 0x1234 https://rpc.example/secret");

describe("describeWalletError", () => {
  it.each([
    [new UserRejectedRequestError(cause), /cancelled the request/],
    [new Error("outer", { cause: new UserRejectedRequestError(cause) }), /cancelled the request/],
    [Object.assign(new Error("nope"), { code: 4001 }), /cancelled the request/],
    [new ProviderDisconnectedError(cause), /no longer connected/],
    [new ResourceUnavailableRpcError(cause), /already shows a request/],
    [new InsufficientFundsError(), /a little ETH on Base/],
    [new SwitchChainError(cause), /Switch it to Base/],
    [new HttpRequestError({ url: "https://rpc.example/secret" }), /network does not answer/],
    [new WaitForTransactionReceiptTimeoutError({ hash: "0x12" }), /go on waiting/],
    [new TypeError("Failed to fetch"), /Could not reach the server/],
    [cause, /use another wallet/],
    ["boom", /use another wallet/],
  ])("%s", (error, text) => {
    const message = describeWalletError(error, network);
    expect(message).toMatch(text);
    expect(message).not.toMatch(/0x1234|rpc\.example/);
  });

  it("shows our own texts as they are", () => {
    expect(describeWalletError(new CheckoutError("Pick another coin."), network)).toBe(
      "Pick another coin.",
    );
  });
});
