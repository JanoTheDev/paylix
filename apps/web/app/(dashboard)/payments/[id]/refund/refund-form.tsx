"use client";

import dynamic from "next/dynamic";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import { AddressText, HashText, KeyValueList } from "@/components/paykit";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { errorMessage } from "@/lib/error-message";
import { formatAmount, formatDate, formatDateTime } from "@/lib/format";
import { readCents, readSentRefund, type SentRefund, saveSentRefund } from "./sent-refund";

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
const RefundWallet = dynamic(() => import("./refund-wallet"), {
  ssr: false,
  loading: () => (
    <Button disabled className="w-full">
      Loading wallets…
    </Button>
  ),
});

const TX_HASH = /^0x[0-9a-f]{64}$/i;
const wait = (ms: number) => new Promise((done) => setTimeout(done, ms));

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
  const left = payment.amount - payment.refundedCents;
  const [amount, setAmount] = useState(((request?.amount ?? left) / 100).toFixed(2));
  const [reason, setReason] = useState("");
  const [sent, setSent] = useState<SentRefund | null>(null);
  const [manual, setManual] = useState(false);
  const [hash, setHash] = useState("");
  const [recording, setRecording] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const busy = useRef(false);

  useEffect(() => {
    const found = readSentRefund(payment.id);
    setSent(found);
    if (found) {
      setAmount((found.cents / 100).toFixed(2));
      setReason(found.reason);
    }
  }, [payment.id]);

  const cents = readCents(amount, left);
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
        const code = body?.error?.code;
        // An answer that got lost: the first try has recorded it.
        if (res.ok || (code === "duplicate" && attempt > 1)) {
          keep(null);
          toast.success("Refund recorded");
          router.push(back);
          router.refresh();
          return;
        }
        if (code === "tx_not_found" && attempt < 6) {
          await wait(3_000);
          continue;
        }
        // The transfer failed on the network: no money moved, so it may be sent again.
        if (code === "tx_reverted") keep(null);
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

  return (
    <div className="flex flex-col gap-6">
      <KeyValueList
        items={[
          { label: "Product", value: payment.product },
          { label: "Customer", value: payment.customer },
          { label: "Paid", value: `${formatAmount(payment.amount)} on ${formatDate(payment.createdAt)}` },
          { label: "Refunded so far", value: formatAmount(payment.refundedCents) },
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

      {sent?.txHash ? (
        <div className="flex flex-col gap-4">
          <Alert>
            <AlertDescription>
              You sent {formatAmount(sent.cents)} on {formatDateTime(sent.at)} (
              <HashText hash={sent.txHash} networkKey={payment.networkKey} />
              ). It is not recorded yet. Do not send it again.
            </AlertDescription>
          </Alert>
          <Button
            disabled={recording}
            onClick={() => sent.txHash && record(sent.txHash, sent.cents, sent.reason)}
          >
            {recording ? "Checking the transfer…" : "Record this refund"}
          </Button>
          <Button variant="ghost" size="sm" disabled={recording} onClick={() => keep(null)}>
            The transfer failed or was replaced. Start again
          </Button>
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
              value={amount}
              readOnly={request !== null}
              aria-invalid={cents === null}
              aria-describedby="refund-amount-hint"
              onChange={(e) => setAmount(e.target.value)}
            />
            <p
              id="refund-amount-hint"
              className={`text-xs ${cents === null ? "text-destructive" : "text-foreground-muted"}`}
            >
              {request ? "The amount the customer asked for." : `From $0.01 to ${formatAmount(left)}.`}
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
            <form
              className="flex flex-col gap-2"
              onSubmit={(e) => {
                e.preventDefault();
                if (cents === null) return;
                if (!TX_HASH.test(hash.trim())) {
                  setError("A transaction starts with 0x and has 64 more characters.");
                  return;
                }
                void record(hash.trim(), cents, reason);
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
              <Button type="submit" disabled={recording || cents === null}>
                {recording ? "Checking the transfer…" : "Record refund"}
              </Button>
            </form>
          ) : (
            <RefundWallet
              payment={payment}
              token={token}
              cents={cents}
              recording={recording}
              onError={setError}
              onStart={() =>
                cents !== null &&
                keep({ cents, reason, txHash: null, at: new Date().toISOString() })
              }
              onCancelled={() => keep(null)}
              onSent={(txHash) => {
                if (cents === null) return;
                keep({ cents, reason, txHash, at: new Date().toISOString() });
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
    </div>
  );
}
