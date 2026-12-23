"use client";

import dynamic from "next/dynamic";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import { AddressText, ConfirmDialog, HashText, KeyValueList } from "@/components/paykit";
import { useRefresh } from "@/components/refresh";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { errorMessage } from "@/lib/error-message";
import { formatAmount, formatDate, formatDateTime } from "@/lib/format";
import { loadAgain } from "@/lib/load-again";
import type { RefundState } from "./state/route";
import {
  hasChanged,
  keyOf,
  readAnswer,
  readCents,
  readSentRefund,
  type SentRefund,
  saveSentRefund,
  startRefund,
} from "./sent-refund";

export interface RefundToken {
  symbol: string;
  decimals: number;
  address: `0x${string}`;
  chainId: number;
  networkName: string;
}

export interface RefundPayment {
  id: string;
  amount: number;
  refundedCents: number;
  networkKey: string;
  buyer: `0x${string}`;
  merchant: `0x${string}`;
  createdAt: Date;
  product: string;
  customer: string;
}

// The wallet kit is large and only needed for sending.
const RefundWallet = dynamic(() => loadAgain(() => import("./refund-wallet")), {
  ssr: false,
  loading: () => (
    <Button disabled className="w-full">
      Loading wallets…
    </Button>
  ),
});

const TX_HASH = /^0x[0-9a-f]{64}$/i;
const wait = (ms: number) => new Promise((done) => setTimeout(done, ms));

/** What the server knows now. NULL when it cannot be asked. */
async function readState(paymentId: string): Promise<RefundState | null> {
  try {
    const res = await fetch(`/payments/${paymentId}/refund/state`, { cache: "no-store" });
    return res.ok ? await res.json() : null;
  } catch {
    return null;
  }
}

const has = (state: RefundState | null, txHash: string) =>
  state?.recorded.includes(txHash.toLowerCase()) ?? false;

export function RefundForm({
  payment,
  token,
  request,
}: {
  payment: RefundPayment;
  token: RefundToken;
  /** The customer's request: its amount and reason are fixed. */
  request: { id: string; amount: number; reason: string | null } | null;
}) {
  const router = useRouter();
  const refresh = useRefresh();
  // What the server says right before a transfer counts at once, also when the
  // page cannot be loaded anew.
  const [seen, setSeen] = useState<{ of: RefundPayment; cents: number } | null>(null);
  const refundedCents = seen?.of === payment ? seen.cents : payment.refundedCents;
  const left = payment.amount - refundedCents;
  const [amount, setAmount] = useState(((request?.amount ?? left) / 100).toFixed(2));
  const [reason, setReason] = useState("");
  const [sent, setSent] = useState<SentRefund | null>(null);
  const [manual, setManual] = useState(false);
  const [hash, setHash] = useState("");
  const [recording, setRecording] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [confirming, setConfirming] = useState(false);
  /** The request a refund was sent for, when somebody has closed it since. */
  const [closedRequest, setClosedRequest] = useState<string | null>(null);
  const busy = useRef(false);
  const here = useRef(true);
  const requestId = request?.id ?? null;

  useEffect(() => {
    here.current = true;
    const found = readSentRefund(payment.id);
    setSent(found);
    // The amount of a request is the customer's, whatever was sent before.
    if (found && !requestId && !found.requestId) {
      setAmount((found.cents / 100).toFixed(2));
      setReason(found.reason);
    }
    if (found && !(requestId && found.requestId === requestId)) {
      void readState(payment.id).then((state) => {
        if (!state || readSentRefund(payment.id)?.at !== found.at) return;
        // Recorded, but the answer never arrived.
        if (found.txHash && has(state, found.txHash)) {
          saveSentRefund(payment.id, null);
          if (here.current) setSent(null);
        } else if (found.requestId && !state.openRequests.includes(found.requestId)) {
          if (!here.current) return;
          setClosedRequest(found.requestId);
          if (!requestId) setAmount((found.cents / 100).toFixed(2));
        }
      });
    }
    const follow = (event: StorageEvent) => {
      if (event.key === keyOf(payment.id)) setSent(readSentRefund(payment.id));
    };
    window.addEventListener("storage", follow);
    return () => {
      here.current = false;
      window.removeEventListener("storage", follow);
    };
  }, [payment.id, requestId]);

  const tooMuch = request !== null && request.amount > left;
  const cents = request ? (tooMuch ? null : request.amount) : readCents(amount, left);
  /** What was sent belongs to another request, or to the payment itself. */
  const closed = sent?.requestId != null && sent.requestId === closedRequest;
  const sentFor = closed ? null : (sent?.requestId ?? null);
  const otherJob = sent !== null && sentFor !== requestId;
  /** What the browser knew before this try, to go back to when the wallet refuses. */
  const before = useRef<SentRefund | null>(null);
  const back = request ? "/refund-requests" : "/payments";

  function keep(next: SentRefund | null) {
    const kept = saveSentRefund(payment.id, next);
    setSent(next);
    return kept;
  }

  /** Asks the server to check and record a transfer. The server's node may see it a moment later. */
  async function record(txHash: string, sum: number, why: string) {
    if (busy.current) return;
    busy.current = true;
    setRecording(true);
    setError(null);
    try {
      for (let attempt = 1; ; attempt++) {
        const res = await fetch(
          request ? `/api/refund-requests/${request.id}/approve` : `/api/payments/${payment.id}/refund`,
          {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify(
              request ? { txHash } : { amount: sum, reason: why.trim() || undefined, txHash },
            ),
          },
        );
        const body = await res.json().catch(() => null);
        const code: string | undefined = body?.error?.code;
        const meaning = readAnswer({
          ok: res.ok,
          code,
          forRequest: request !== null,
          recorded: !res.ok && has(await readState(payment.id), txHash),
        });
        // An old transaction entered by mistake says nothing about the one sent last.
        const isLast = readSentRefund(payment.id)?.txHash?.toLowerCase() === txHash.toLowerCase();
        if (meaning === "recorded" || meaning === "already") {
          if (meaning === "recorded" || isLast) keep(null);
          toast.success(
            meaning === "recorded" ? "Refund recorded" : "This transfer is already recorded",
          );
          if (here.current) {
            router.push(back);
            refresh();
          }
          return;
        }
        if (meaning === "other_job") {
          setError(
            "This transfer is already recorded as a refund of this payment, but not for this request. Do not send it again. Decline the request if it is settled.",
          );
          return;
        }
        if (meaning === "wait") {
          if (attempt < 6) {
            await wait(3_000);
            continue;
          }
          setError(
            "The network does not know this transaction yet. Try again in a moment. If you sped it up in your wallet, it has a new transaction: enter that one.",
          );
          return;
        }
        // It failed on the network: no money moved, so it may be sent again.
        if (meaning === "reverted" && isLast) keep(null);
        setError(errorMessage(body, "The refund could not be recorded. Please try again."));
        return;
      }
    } catch (err) {
      setError(errorMessage(err, "The refund could not be recorded. Please try again."));
    } finally {
      busy.current = false;
      setRecording(false);
    }
  }

  const startAgain = (
    <Button variant="ghost" size="sm" disabled={recording} onClick={() => setConfirming(true)}>
      The transfer failed. Start again
    </Button>
  );
  const hashForm = (sum: number | null, why: string) => (
    <form
      className="flex flex-col gap-2"
      onSubmit={(e) => {
        e.preventDefault();
        if (sum === null) return;
        if (!TX_HASH.test(hash.trim())) {
          setError("A transaction starts with 0x and has 64 more characters.");
          return;
        }
        void record(hash.trim(), sum, why);
      }}
    >
      <Label htmlFor="refund-hash">Transaction of the transfer</Label>
      <Input
        id="refund-hash"
        value={hash}
        placeholder="0x…"
        className="font-mono"
        onChange={(e) => setHash(e.target.value)}
      />
      <Button type="submit" disabled={recording || sum === null}>
        {recording ? "Checking the transfer…" : "Record refund"}
      </Button>
    </form>
  );

  return (
    <div className="flex flex-col gap-6">
      <KeyValueList
        items={[
          { label: "Product", value: payment.product },
          { label: "Customer", value: payment.customer },
          { label: "Paid", value: `${formatAmount(payment.amount)} on ${formatDate(payment.createdAt)}` },
          { label: "Refunded so far", value: formatAmount(refundedCents) },
          { label: "Token", value: `${token.symbol} on ${token.networkName}` },
          {
            label: "From your wallet",
            value: <AddressText address={payment.merchant} link networkKey={payment.networkKey} />,
          },
          {
            label: "To the customer",
            value: <AddressText address={payment.buyer} link networkKey={payment.networkKey} />,
          },
          ...(request?.reason ? [{ label: "Customer's reason", value: request.reason }] : []),
        ]}
      />

      {error && (
        <Alert variant="destructive" role="alert">
          <AlertDescription>{error}</AlertDescription>
        </Alert>
      )}

      {sent && otherJob ? (
        <div className="flex flex-col gap-4">
          <Alert>
            <AlertDescription>
              A refund of {formatAmount(sent.cents)}{" "}
              {closed
                ? "for a request that is closed now"
                : sent.requestId
                  ? "for a request of the customer"
                  : "without a request"}{" "}
              was started
              here on {formatDateTime(sent.at)}
              {sent.txHash && (
                <>
                  {" "}
                  (<HashText hash={sent.txHash} networkKey={payment.networkKey} />)
                </>
              )}{" "}
              and is not recorded yet. Finish that one first.
            </AlertDescription>
          </Alert>
          <Button asChild>
            <Link
              href={`/payments/${payment.id}/refund${sentFor ? `?request=${sentFor}` : ""}`}
            >
              Go to that refund
            </Link>
          </Button>
          {startAgain}
        </div>
      ) : sent?.txHash ? (
        <div className="flex flex-col gap-4">
          <Alert>
            <AlertDescription>
              You sent {formatAmount(sent.cents)} on {formatDateTime(sent.at)} (
              <HashText hash={sent.txHash} networkKey={payment.networkKey} />
              ). It is not recorded yet. Do not send it again.
              {closed && " The request it was for is closed, so it is recorded without one."}
            </AlertDescription>
          </Alert>
          <Button
            disabled={recording}
            onClick={() => sent.txHash && record(sent.txHash, sent.cents, sent.reason)}
          >
            {recording ? "Checking the transfer…" : "Record this refund"}
          </Button>
          {manual ? (
            hashForm(sent.cents, sent.reason)
          ) : (
            <Button
              variant="ghost"
              size="sm"
              disabled={recording}
              onClick={() => setManual(true)}
            >
              I sped it up or replaced it: enter the new transaction
            </Button>
          )}
          {startAgain}
        </div>
      ) : (
        <div className="flex flex-col gap-4">
          {sent && (
            <Alert>
              <AlertDescription>
                A refund of {formatAmount(sent.cents)} was started here on {formatDateTime(sent.at)}.
                Look in your wallet whether it was sent before you send another one. If it was, enter
                its transaction below.
              </AlertDescription>
            </Alert>
          )}
          <div className="flex flex-col gap-2">
            <Label htmlFor="refund-amount">Amount in US dollars</Label>
            <Input
              id="refund-amount"
              inputMode="decimal"
              value={request ? (request.amount / 100).toFixed(2) : amount}
              readOnly={request !== null}
              aria-invalid={cents === null}
              aria-describedby="refund-amount-hint"
              onChange={(e) => setAmount(e.target.value)}
            />
            <p
              id="refund-amount-hint"
              className={`text-xs ${cents === null ? "text-destructive" : "text-foreground-muted"}`}
            >
              {tooMuch
                ? "The customer asks for more than what is left of this payment."
                : request
                  ? "The amount the customer asked for."
                  : `From $0.01 to ${formatAmount(left)}.`}
            </p>
          </div>
          {!request && (
            <div className="flex flex-col gap-2">
              <Label htmlFor="refund-reason">Reason (optional)</Label>
              <Input
                id="refund-reason"
                value={reason}
                maxLength={500}
                onChange={(e) => setReason(e.target.value)}
              />
            </div>
          )}
          {manual ? (
            hashForm(cents, reason)
          ) : tooMuch ? null : (
            <RefundWallet
              payment={payment}
              token={token}
              cents={cents}
              recording={recording}
              onError={setError}
              onStart={async () => {
                if (cents === null) return "Enter an amount.";
                const others =
                  "Another tab has sent or started a refund of this payment. Nothing was sent here.";
                // First the browser, then the server: another tab forgets its
                // refund only once the server has it, so one of the two knows.
                if (hasChanged(payment.id, sent)) {
                  setSent(readSentRefund(payment.id));
                  return others;
                }
                // shortcut: two people pressing within the same seconds still both
                // send, reserve the refund on the server when teams run into that.
                const state = await readState(payment.id);
                if (!state) {
                  return "Paylix could not check what was refunded already. Nothing was sent. Please try again.";
                }
                if (requestId && !state.openRequests.includes(requestId)) {
                  return "This request is no longer open. Somebody approved or declined it. Nothing was sent.";
                }
                if (state.refundedCents !== refundedCents) {
                  setSeen({ of: payment, cents: state.refundedCents });
                  refresh();
                  return "This payment was refunded in the meantime. Nothing was sent. Check the amounts before you go on.";
                }
                const next = { cents, reason, txHash: null, at: new Date().toISOString(), requestId };
                const started = startRefund(payment.id, sent, next);
                if (started === "changed") {
                  setSent(readSentRefund(payment.id));
                  return others;
                }
                if (started === "not_kept") {
                  return "This browser does not let the page remember a sent refund. Allow site data, or send it another way and enter the transaction.";
                }
                before.current = sent;
                setSent(next);
                return null;
              }}
              onCancelled={() => keep(before.current)}
              onSent={(txHash) => {
                if (cents === null) return;
                keep({ cents, reason, txHash, at: new Date().toISOString(), requestId });
              }}
              onMined={(txHash) => cents !== null && void record(txHash, cents, reason)}
            />
          )}
          <Button variant="ghost" size="sm" onClick={() => setManual(!manual)}>
            {manual ? "Send with a wallet in this browser" : "I already sent it another way"}
          </Button>
        </div>
      )}

      <Button variant="outline" asChild>
        <Link href={back}>Back</Link>
      </Button>
      <ConfirmDialog
        open={confirming}
        onOpenChange={setConfirming}
        title="Are you sure that no money was sent?"
        description="A transfer that you sped up in your wallet has a new transaction, but it did pay. Look in your wallet first. If you send again after it paid, the customer gets the money twice."
        confirmLabel="Nothing was sent, start again"
        variant="destructive"
        onConfirm={() => {
          keep(null);
          setManual(false);
          setError(null);
        }}
      />
    </div>
  );
}
