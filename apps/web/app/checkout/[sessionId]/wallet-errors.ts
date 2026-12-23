import { errorMessage } from "@/lib/error-message";
import { CheckoutError } from "./sign-checkout";
import type { CheckoutNetwork } from "./types";

/** The error itself and everything it wraps: wallets bury the reason deep. */
function chainOf(err: unknown): { name: string; message: string; code: unknown }[] {
  const found = [];
  for (let e = err, depth = 0; e && typeof e === "object" && depth < 10; depth++) {
    const { name = "", message = "", code, cause } = e as Record<string, unknown>;
    found.push({ name: String(name), message: String(message), code });
    e = cause;
  }
  return found;
}

/** What went wrong in the wallet, and what the buyer can do about it. */
export function describeWalletError(err: unknown, network: CheckoutNetwork): string {
  if (err instanceof CheckoutError) return err.message;
  const chain = chainOf(err);
  const has = (names: RegExp, codes: number[], words?: RegExp) =>
    chain.some(
      (e) => names.test(e.name) || codes.includes(Number(e.code)) || words?.test(e.message),
    );

  if (has(/^UserRejected/, [4001, 5000], /user (rejected|denied|cancell?ed)/i)) {
    return "You cancelled the request in your wallet. Nothing was charged.";
  }
  if (has(/^(ConnectorNotConnected|ConnectorAccountNotFound|ProviderDisconnected)/, [4900])) {
    return "Your wallet is no longer connected. Nothing was charged. Connect it again to go on.";
  }
  if (has(/^ResourceUnavailable/, [-32002])) {
    return "Your wallet already shows a request. Open the wallet and answer it, then try again.";
  }
  if (has(/^InsufficientFunds/, [], /insufficient funds/i)) {
    return `Your wallet needs a little ${network.gasSymbol} on ${network.name} for the network fee of the approval. Nothing was charged.`;
  }
  if (
    has(/^(SwitchChain|ChainMismatch|ChainNotConfigured|ConnectorChainMismatch)/, [4901, 4902], /active chain/i)
  ) {
    return `Your wallet is on another network. Switch it to ${network.name}, then try again. Nothing was charged.`;
  }
  if (has(/^WaitForTransactionReceiptTimeout/, [])) {
    return "The network takes longer than usual to confirm the approval. Nothing was charged. Press the button again to go on waiting: you do not approve twice. If your wallet shows that it failed, load this page again.";
  }
  if (has(/^(HttpRequest|Timeout|WebSocketRequest)Error$/, [])) {
    return "The network does not answer right now. Nothing was charged. Please try again in a moment.";
  }
  if (chain.length === 1 && err instanceof TypeError && /fetch|network|load failed/i.test(err.message)) {
    return errorMessage(err, "");
  }
  return "Your wallet could not do this. Nothing was charged. Try again, or use another wallet.";
}
