"use client";

import { useEffect, useRef, useState } from "react";
import { useAppKit, useDisconnect } from "@reown/appkit/react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { type Hex, maxUint256 } from "viem";
import {
  useAccount,
  usePublicClient,
  useSignTypedData,
  useSwitchChain,
  useWriteContract,
} from "wagmi";
import { MonoText } from "@/components/mono-text";
import { Web3Providers } from "@/components/providers";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { errorMessage } from "@/lib/error-message";
import { formatAmount, formatDateTime } from "@/lib/format";
import { PERMIT2_ADDRESS } from "@/lib/typed-data";
import type { CheckoutApi } from "./checkout-api";
import { chargeText, everyText, termsOf } from "./order-summary";
import {
  CheckoutError,
  needsApproval,
  type PayableCheckout,
  readWallet,
  signCheckout,
  type WalletReads,
} from "./sign-checkout";
import type { Checkout } from "./types";
import { describeWalletError } from "./wallet-errors";

export interface WalletPayProps {
  checkout: PayableCheckout;
  api: CheckoutApi;
  /** The button offers the free trial rather than the price. */
  trial: boolean;
  /** The email address the server knows, which decides about a trial. */
  savedEmail: string;
  /** Why the buyer cannot pay yet, or null. */
  blocked: string | null;
  /** Stores what the buyer typed and reads the checkout again; null when that failed. */
  prepare: () => Promise<Checkout | null>;
  refresh: () => Promise<unknown>;
  /** Asks for a new quote in the same coin, with today's fee; false when that is refused. */
  requote: () => Promise<boolean>;
  onBusy: (busy: boolean) => void;
  onRelayed: (txHash: string) => void;
  onTrialStarted: (answer: Record<string, unknown>) => void;
  /** Why this buyer gets no free trial; null while they do. */
  onTrialRefused: (reason: string | null) => void;
}

/** Loaded on its own, after the order is on the screen: the wallet kit is large. */
export default function WalletPay(props: WalletPayProps) {
  return (
    <Web3Providers>
      <PayPanel {...props} />
    </Web3Providers>
  );
}

const TRIAL_REFUSALS: Record<string, string> = {
  wallet_inactive: "Free trials need a wallet that has been used before.",
  token_not_supported: "There is no free trial when you pay with this coin.",
};

/** USDT answers nothing here, other tokens a boolean: neither is read. */
const APPROVE_ABI = [
  {
    name: "approve",
    type: "function",
    stateMutability: "nonpayable",
    inputs: [
      { name: "spender", type: "address" },
      { name: "value", type: "uint256" },
    ],
    outputs: [],
  },
] as const;

/** All that the page says about the price, now and later. */
const priceRead = ({ state, coupon }: Pick<Checkout, "state" | "coupon">) =>
  JSON.stringify([
    state.tokenSymbol,
    state.amount,
    state.subtotalAmount,
    state.discountAmount,
    state.taxAmount,
    state.taxRateBps,
    coupon?.duration,
    coupon?.durationInCycles,
  ]);

/** Signatures that never reached the network may be sent again for this long. */
const REUSE_SIGNATURES_MS = 10 * 60 * 1000;

function PayPanel(props: WalletPayProps) {
  const { checkout, api, trial, blocked, onTrialRefused } = props;
  const { token, network, state, product } = checkout;
  const startsAt = checkout.change?.startsAt ?? null;
  /** Something is signed now and paid later. */
  const later = trial || startsAt !== null;
  const { open } = useAppKit();
  const { disconnect } = useDisconnect();
  const { address, chainId, status } = useAccount();
  const client = usePublicClient({ chainId: network.chainId });
  const { switchChainAsync } = useSwitchChain();
  const { signTypedDataAsync } = useSignTypedData();
  const { writeContractAsync } = useWriteContract();
  const queryClient = useQueryClient();

  const [step, setStep] = useState<{ text: string; inWallet: boolean } | null>(null);
  const [error, setError] = useState<string | null>(null);
  /** The server knows other terms than this page, so signing again cannot help. */
  const [outdated, setOutdated] = useState(false);
  // Also a lock: two quick clicks both run before React has drawn the first.
  const attempt = useRef<{ sending: boolean } | null>(null);
  /** An approval that was sent and not seen on the network yet. */
  const approving = useRef<{ key: string; hash: Hex } | null>(null);
  const signed = useRef<{ key: string; at: number; body: Record<string, unknown> } | null>(null);

  const readsQuery = {
    queryKey: ["wallet", address, network.chainId, token.address, checkout.type],
    queryFn: (): Promise<WalletReads> => {
      if (!client || !address) throw new Error("No wallet is connected");
      return readWallet(client, checkout, address, api.now());
    },
  };
  const charge = BigInt(state.amount);
  const { data: reads } = useQuery({
    ...readsQuery,
    enabled: !!client && !!address,
    // Coins that arrive while the page is open are noticed by themselves.
    refetchInterval: (query) =>
      query.state.data && query.state.data.balance < charge ? 5_000 : false,
  });
  const missing = !later && reads && reads.balance < charge ? charge - reads.balance : 0n;
  const approvalNeeded = reads ? needsApproval(checkout, reads) : false;

  const { data: eligibility } = useQuery({
    queryKey: ["trial", checkout.id, address, props.savedEmail, token.symbol],
    enabled: product.trialSeconds > 0 && !!address,
    queryFn: async () => {
      const answer = await api.request(`/trial-eligibility?buyer=${address}`, "GET");
      if (!answer.ok) throw new Error(errorMessage(answer.body, "Unknown"));
      return answer.body as { eligible: boolean; reason?: string };
    },
  });
  useEffect(() => {
    // Unknown stays an offer: the server refuses rather than charges.
    if (!eligibility) return;
    onTrialRefused(
      eligibility.eligible
        ? null
        : (TRIAL_REFUSALS[eligibility.reason ?? ""] ??
            "You have already used the free trial of this product."),
    );
  }, [eligibility, onTrialRefused]);

  function finish(message: string | null) {
    attempt.current = null;
    setStep(null);
    setError(message);
    props.onBusy(false);
  }

  // A wallet that is unplugged or changed in the middle cannot finish signing.
  const buyer = useRef(address);
  useEffect(() => {
    if (buyer.current === address) return;
    buyer.current = address;
    if (attempt.current && !attempt.current.sending) {
      finish("Your wallet was disconnected or changed. Nothing was charged. Please try again.");
    } else if (!attempt.current) {
      setError(null);
    }
  });

  async function approvePermit2(from: `0x${string}`, current: bigint, stillWanted: () => void) {
    if (!client) throw new Error("No network client");
    const call = (value: bigint) =>
      ({
        address: token.address,
        abi: APPROVE_ABI,
        functionName: "approve",
        args: [PERMIT2_ADDRESS, value],
        chainId: network.chainId,
        account: from,
      }) as const;
    const send = async (value: bigint) => {
      const key = [from, token.address, value].join();
      if (approving.current?.key !== key) {
        setStep({ text: `Step 1 of 3: approve ${token.symbol} in your wallet`, inWallet: true });
        const hash = await writeContractAsync(call(value));
        approving.current = { key, hash };
        stillWanted();
      }
      setStep({ text: "Step 1 of 3: waiting for the network", inWallet: false });
      const receipt = await client.waitForTransactionReceipt({ hash: approving.current.hash });
      approving.current = null;
      stillWanted();
      if (receipt.status !== "success") {
        throw new CheckoutError("The approval failed on the network. Please try again.");
      }
    };
    // USDT on Ethereum wants an old approval taken back before a new one.
    if (current > 0n) {
      const accepted = await client.simulateContract(call(maxUint256)).then(
        () => true,
        () => false,
      );
      if (!accepted) await send(0n);
    }
    await send(maxUint256);
  }

  async function pay() {
    if (attempt.current || !address || !client) return;
    const mine = { sending: false };
    attempt.current = mine;
    const stillWanted = () => {
      if (attempt.current !== mine) throw new CheckoutError("");
    };
    props.onBusy(true);
    setError(null);
    setStep({ text: "Checking your order…", inWallet: false });
    try {
      const [latest, fresh] = await Promise.all([
        props.prepare(),
        queryClient.fetchQuery({ ...readsQuery, staleTime: 0 }),
      ]);
      stillWanted();
      if (!latest) return finish(null);
      if (priceRead(latest) !== priceRead(checkout)) {
        return finish("The price has changed. Check the new one, then press the button again.");
      }
      if (!["active", "viewed", "abandoned"].includes(latest.state.status)) return finish(null);
      if (!later && fresh.balance < charge) return finish(null);

      const order = { ...checkout, state: latest.state, coupon: latest.coupon };
      const { status: _, ...terms } = latest.state;
      const key = JSON.stringify([address, trial, terms, latest.coupon]);
      let body =
        signed.current?.key === key && Date.now() - signed.current.at < REUSE_SIGNATURES_MS
          ? signed.current.body
          : null;
      if (!body) {
        if (chainId !== network.chainId) {
          setStep({ text: `Switch your wallet to ${network.name}`, inWallet: true });
          await switchChainAsync({ chainId: network.chainId });
          stillWanted();
        }
        const approve = needsApproval(order, fresh);
        if (approve) await approvePermit2(address, fresh.permit2Approval ?? 0n, stillWanted);
        const before = approve ? 1 : 0;
        const now = api.now();
        body = await signCheckout({
          checkout: order,
          buyer: address,
          reads: fresh,
          firstCharge: firstChargeOf(checkout, trial, now),
          now,
          sign: async (request, n) => {
            const what = n === 1 ? `allow ${token.symbol} payments` : "confirm the amount and seller";
            setStep({
              text: `Step ${n + before} of ${2 + before}: ${what} in your wallet`,
              inWallet: true,
            });
            const signature = await signTypedDataAsync({
              ...request,
              account: address,
            } as Parameters<typeof signTypedDataAsync>[0]);
            stillWanted();
            return signature as Hex;
          },
        });
        signed.current = { key, at: Date.now(), body };
      }
      mine.sending = true;
      setStep({ text: later ? "Saving your subscription…" : "Sending your payment…", inWallet: false });
      await relay(body);
    } catch (err) {
      if (attempt.current !== mine) return;
      if (!(err instanceof CheckoutError)) console.error("[checkout]", err);
      finish(describeWalletError(err, network));
    }
  }

  async function relay(body: Record<string, unknown>) {
    let answer: Awaited<ReturnType<CheckoutApi["request"]>>;
    try {
      answer = await api.request("/relay", "POST", body);
    } catch {
      // It may have arrived all the same. The same signatures can pay only once.
      await props.refresh().catch(() => {});
      return finish(
        "The connection was lost. Press the button again: you will not be charged twice.",
      );
    }
    // Only a 503 promises that nothing was sent and the signatures still work.
    if (answer.status !== 503) signed.current = null;

    if (answer.ok) {
      finish(null);
      if (answer.body.trial) props.onTrialStarted(answer.body);
      else props.onRelayed(String(answer.body.txHash));
      return;
    }
    const message = errorMessage(answer.body, "The payment could not be sent. Please try again.");
    switch (answer.code) {
      case "session_already_relayed":
        if (typeof answer.body.txHash === "string") {
          finish(null);
          return props.onRelayed(answer.body.txHash);
        }
        break;
      case "trial_unavailable":
        finish(null);
        return props.onTrialRefused(message);
      case "fee_above_signed_max":
        return finish(
          (await props.requote().catch(() => false))
            ? "The payment fee has changed. Nothing was charged. Press the button again."
            : "The payment fee has changed. Nothing was charged. Open the checkout again from the shop, or ask for a new link.",
        );
      case "trial_signature_too_short":
      case "deadline_out_of_window":
      case "invalid_signature":
        setOutdated(true);
        return finish(
          "This order may have changed since you opened it. Nothing was charged. Load it again to see the current terms. If you read this a second time, use another wallet: some smart wallets cannot pay here.",
        );
      case "approval_required":
        void queryClient.invalidateQueries({ queryKey: readsQuery.queryKey });
        break;
      case "relay_in_flight":
        // Another tab is paying; look again when it is done.
        setTimeout(() => void props.refresh().catch(() => {}), 3_000);
        break;
    }
    finish(message);
    if (answer.status === 409) await props.refresh().catch(() => {});
  }

  if (status !== "connected" && !(status === "reconnecting" && address)) {
    return (
      <div className="flex flex-col gap-3">
        <Button size="xl" onClick={() => void open()}>
          Connect wallet
        </Button>
        {error && <ErrorAlert text={error} />}
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-3">
      <div className="flex items-center justify-between rounded-lg border border-border bg-background px-3.5 py-2.5">
        <MonoText address className="text-[13px] text-muted-foreground">
          {address}
        </MonoText>
        <button
          type="button"
          onClick={() => void disconnect().catch(() => {})}
          disabled={step !== null}
          className="rounded text-xs text-muted-foreground outline-none hover:text-foreground focus-visible:ring-[3px] focus-visible:ring-primary/30 disabled:opacity-50"
        >
          Disconnect
        </button>
      </div>

      {missing > 0n && reads && (
        <NotEnough checkout={checkout} api={api} address={address} missing={missing} balance={reads.balance} />
      )}

      <Button
        size="xl"
        className="h-auto min-h-11 whitespace-normal py-2"
        onClick={() => (outdated ? window.location.reload() : void pay())}
        disabled={!outdated && (step !== null || blocked !== null || missing > 0n)}
        aria-describedby="checkout-explained"
      >
        {outdated ? "Load the order again" : step ? step.text : payLabel(checkout, trial)}
      </Button>
      <p className="sr-only" role="status">
        {step?.text}
      </p>

      {step?.inWallet && (
        <p className="text-center text-xs text-muted-foreground">
          Open your wallet if nothing appears.{" "}
          <button
            type="button"
            className="underline underline-offset-4 hover:text-foreground"
            onClick={() => finish(null)}
          >
            Start over
          </button>
        </p>
      )}
      {error && <ErrorAlert text={error} />}
      {blocked && !step && (
        <p className="text-center text-xs text-warning" role="status">
          {blocked}
        </p>
      )}
      <Explanation checkout={checkout} trial={trial} approvalNeeded={approvalNeeded} now={api.now} />
    </div>
  );
}

function firstChargeOf(checkout: PayableCheckout, trial: boolean, now: Date): Date | null {
  if (trial) return new Date(now.getTime() + checkout.product.trialSeconds * 1000);
  return checkout.change?.startsAt ? new Date(checkout.change.startsAt) : null;
}

function payLabel(checkout: PayableCheckout, trial: boolean): string {
  if (trial) return "Start free trial";
  if (checkout.change?.startsAt) return "Confirm change";
  const amount = formatAmount(checkout.state.amount, checkout.token);
  if (checkout.type !== "subscription") return `Pay ${amount}`;
  // With a coupon on the first payments the full story is in the text below.
  return termsOf(checkout).discount
    ? `Subscribe, ${amount} now`
    : `Subscribe for ${amount} ${everyText(checkout.product.billingInterval)}`;
}

function ErrorAlert({ text }: { text: string }) {
  return (
    <Alert variant="destructive">
      <AlertDescription className="text-xs">{text}</AlertDescription>
    </Alert>
  );
}

/** In plain words: what is signed, what it costs and when, and how to stop. */
function Explanation({
  checkout,
  trial,
  approvalNeeded,
  now,
}: {
  checkout: PayableCheckout;
  trial: boolean;
  approvalNeeded: boolean;
  now: () => Date;
}) {
  const { token, network, type, change } = checkout;
  const [start] = useState(now);
  const firstCharge = firstChargeOf(checkout, trial, start);
  const charge = chargeText(checkout, token);
  const signatures = approvalNeeded
    ? `Paying with ${token.symbol} for the first time takes one approval, which costs a small network fee in ${network.gasSymbol}. After it your wallet asks for two free signatures. The approval has no limit and stays: it lets Permit2, a contract that many apps share, move your ${token.symbol}, but only with a signature of yours.`
    : "Your wallet asks for two signatures. They are free: the network fee is paid for you.";

  return (
    <div id="checkout-explained" className="space-y-2 text-xs leading-relaxed text-muted-foreground">
      {type === "subscription" && (
        <p>
          {firstCharge
            ? `Nothing is charged now. You sign now for the first payment on ${formatDateTime(firstCharge)}: ${charge}. `
            : `You pay ${charge}. The first payment is taken now. `}
          {trial && "Cancel before then and you pay nothing. "}
          {change && `It replaces your subscription to ${change.previousProductName}. `}
          You can cancel at any time under &ldquo;Manage subscription&rdquo;.
        </p>
      )}
      <p>{signatures}</p>
      {type === "subscription" && (
        <p>
          Your wallet shows a much larger number. It is a limit for many payments, so that you do
          not have to sign each one. Only the price above can be taken, once per period.
        </p>
      )}
      {token.scheme === "dai-permit" && (
        <p>
          DAI only knows approvals without a limit, so the first signature shows none. Only the
          amount in the second one can be taken.
        </p>
      )}
    </div>
  );
}

function NotEnough({
  checkout,
  api,
  address,
  missing,
  balance,
}: {
  checkout: PayableCheckout;
  api: CheckoutApi;
  address: string | undefined;
  missing: bigint;
  balance: bigint;
}) {
  const { token, network, livemode } = checkout;
  const [funding, setFunding] = useState<"idle" | "busy" | "sent">("idle");
  const [error, setError] = useState<string | null>(null);

  async function fund() {
    setFunding("busy");
    setError(null);
    try {
      const answer = await api.request("/fund-wallet", "POST", { address });
      if (!answer.ok) throw new Error(errorMessage(answer.body, "No test coins were sent."));
      setFunding("sent");
    } catch (err) {
      setError(errorMessage(err, "No test coins were sent."));
      setFunding("idle");
    }
  }

  return (
    <Alert className="border-warning-border bg-warning-muted">
      <AlertTitle className="text-warning">Not enough {token.symbol}</AlertTitle>
      <AlertDescription className="text-xs">
        <p>
          Your wallet has {formatAmount(balance, token)} on {network.name}. You need{" "}
          {formatAmount(missing, token)} more. Send it to this wallet and the page goes on by
          itself, or use another wallet.
        </p>
        {!livemode && token.symbol === "USDC" && (
          <Button
            variant="outline"
            size="sm"
            className="mt-2"
            onClick={() => void fund()}
            disabled={funding !== "idle"}
          >
            {{ idle: "Get 1,000 test USDC", busy: "Sending…", sent: "On its way…" }[funding]}
          </Button>
        )}
        {error && <p className="text-destructive">{error}</p>}
      </AlertDescription>
    </Alert>
  );
}
