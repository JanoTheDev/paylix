"use client";

import { type FormEvent, useId, useState } from "react";
import { toast } from "sonner";
import { EmptyState } from "@/components/paykit/empty-state";
import { HashText } from "@/components/paykit/hash-text";
import { Section } from "@/components/paykit/section";
import { StatusBadge, type StatusKind } from "@/components/paykit/status-badge";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { errorMessage } from "@/lib/error-message";
import { formatDate } from "@/lib/format";
import type { PortalHistory } from "./load-portal";
import { portalFetch } from "./portal-api";

type Payment = PortalHistory["payments"][number];
type Preference = PortalHistory["notifications"][number];

const money = (cents: number, token: string) => `${(cents / 100).toFixed(2)} ${token}`;
const BOX = "overflow-hidden rounded-lg border border-border bg-surface-1";
const LINK =
  "rounded-sm text-primary hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring";

interface HistoryProps {
  history: PortalHistory;
  customerId: string;
  onChanged: () => void;
}

export function History({ history, customerId, onChanged }: HistoryProps) {
  const { payments, invoices, refundRequests } = history;
  const [refund, setRefund] = useState<Payment | null>(null);
  const waiting = new Set(
    refundRequests.filter((r) => r.status === "pending").map((r) => r.paymentId),
  );
  const mayAsk = (p: Payment) =>
    p.status === "confirmed" && p.amount > p.refundedCents && !waiting.has(p.id);

  return (
    <>
      <Section title="Payments">
        <div className={BOX}>
          {payments.length === 0 ? (
            <EmptyState title="No payments yet" description="Your payments will appear here." />
          ) : (
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead className="hidden sm:table-cell">Date</TableHead>
                  <TableHead>Product</TableHead>
                  <TableHead className="text-right">Amount</TableHead>
                  <TableHead className="hidden sm:table-cell">Status</TableHead>
                  <TableHead className="hidden sm:table-cell">Transaction</TableHead>
                  <TableHead>
                    <span className="sr-only">Refund</span>
                  </TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {payments.map((p) => (
                  <TableRow key={p.id}>
                    <TableCell className="hidden sm:table-cell text-foreground-muted">
                      {formatDate(p.createdAt)}
                    </TableCell>
                    <TableCell className="whitespace-normal">
                      {p.productName}
                      {/* A phone has no room for these as columns. */}
                      <span className="mt-1 flex flex-col items-start gap-1 text-xs text-foreground-muted sm:hidden">
                        {formatDate(p.createdAt)}
                        <StatusBadge {...({ kind: "payment", status: p.status } as StatusKind)} />
                        {p.txHash && <HashText hash={p.txHash} networkKey={p.networkKey} />}
                      </span>
                    </TableCell>
                    <TableCell className="text-right font-mono tabular-nums">
                      {money(p.amount, p.token)}
                      {p.refundedCents > 0 && (
                        <span className="block text-xs text-foreground-muted">
                          {money(p.refundedCents, p.token)} refunded
                        </span>
                      )}
                    </TableCell>
                    <TableCell className="hidden sm:table-cell">
                      <StatusBadge {...({ kind: "payment", status: p.status } as StatusKind)} />
                    </TableCell>
                    <TableCell className="hidden sm:table-cell">
                      {p.txHash ? <HashText hash={p.txHash} networkKey={p.networkKey} /> : "—"}
                    </TableCell>
                    <TableCell className="text-right">
                      {mayAsk(p) && (
                        <Button variant="ghost" size="xs" onClick={() => setRefund(p)}>
                          Ask for a refund
                        </Button>
                      )}
                      {waiting.has(p.id) && (
                        <span className="text-xs text-foreground-muted">Refund requested</span>
                      )}
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          )}
        </div>
      </Section>

      {refundRequests.length > 0 && (
        <Section title="Refund requests">
          <ul className={`${BOX} divide-y divide-border text-sm`}>
            {refundRequests.map((r) => {
              const payment = payments.find((p) => p.id === r.paymentId);
              return (
                <li key={r.id} className="flex items-center justify-between gap-4 px-4 py-3">
                  <div className="min-w-0">
                    <p>
                      {payment?.productName ?? "Payment"}{" "}
                      <span className="font-mono text-xs text-foreground-muted">
                        {payment ? money(r.amount, payment.token) : (r.amount / 100).toFixed(2)}
                      </span>
                    </p>
                    {r.merchantReason && (
                      <p className="text-xs text-foreground-muted">{r.merchantReason}</p>
                    )}
                  </div>
                  <Badge variant={REFUND_BADGE[r.status]}>{REFUND_TEXT[r.status]}</Badge>
                </li>
              );
            })}
          </ul>
        </Section>
      )}

      <Section title="Invoices">
        <div className={BOX}>
          {invoices.length === 0 ? (
            <EmptyState title="No invoices yet" description="Invoices appear here once issued." />
          ) : (
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Number</TableHead>
                  <TableHead className="hidden sm:table-cell">Date</TableHead>
                  <TableHead className="text-right">Total</TableHead>
                  <TableHead className="text-right">Download</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {invoices.map((invoice) => (
                  <TableRow key={invoice.id}>
                    <TableCell>
                      <a href={`/i/${invoice.hostedToken}`} className={LINK}>
                        {invoice.number}
                      </a>
                      <span className="block text-xs text-foreground-muted sm:hidden">
                        {formatDate(invoice.issuedAt)}
                      </span>
                    </TableCell>
                    <TableCell className="hidden sm:table-cell text-foreground-muted">
                      {formatDate(invoice.issuedAt)}
                    </TableCell>
                    <TableCell className="text-right font-mono tabular-nums">
                      {money(invoice.totalCents, invoice.currency)}
                    </TableCell>
                    <TableCell className="text-right">
                      <a
                        href={`/i/${invoice.hostedToken}/pdf`}
                        className={LINK}
                        aria-label={`Download invoice ${invoice.number} as PDF`}
                      >
                        PDF
                      </a>
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          )}
        </div>
      </Section>

      <Section title="Emails">
        <ul className={`${BOX} divide-y divide-border`}>
          {history.notifications.map((preference) => (
            <EmailSwitch
              key={preference.category}
              preference={preference}
              customerId={customerId}
            />
          ))}
        </ul>
      </Section>

      {refund && (
        <RefundDialog
          payment={refund}
          customerId={customerId}
          onClose={() => setRefund(null)}
          onSent={() => {
            setRefund(null);
            toast.success("Your request was sent to the shop.");
            onChanged();
          }}
        />
      )}
    </>
  );
}

type RefundStatus = PortalHistory["refundRequests"][number]["status"];
const REFUND_BADGE: Record<RefundStatus, "info" | "success" | "warning" | "default"> = {
  pending: "info",
  approved: "success",
  declined: "warning",
  expired: "default",
};
const REFUND_TEXT: Record<RefundStatus, string> = {
  pending: "Waiting for the shop",
  approved: "Approved",
  declined: "Declined",
  expired: "Expired",
};

const EMAILS: Record<Preference["category"], { label: string; description: string }> = {
  marketing: { label: "News", description: "Product updates and offers." },
  trial_reminders: { label: "Trial reminders", description: "Before a free trial ends." },
  abandonment: { label: "Open orders", description: "When you started an order and did not finish." },
  receipts: { label: "Receipts", description: "Payments and invoices." },
};

function EmailSwitch({ preference, customerId }: { preference: Preference; customerId: string }) {
  const { category } = preference;
  const id = useId();
  const [on, setOn] = useState(preference.optedIn);
  const [busy, setBusy] = useState(false);

  async function change(optedIn: boolean) {
    setBusy(true);
    setOn(optedIn);
    try {
      await portalFetch("notifications", { customerId, category, optedIn }, "PATCH");
    } catch (err) {
      setOn(!optedIn);
      toast.error(errorMessage(err, "This was not saved. Please try again."));
    } finally {
      setBusy(false);
    }
  }

  return (
    <li className="flex items-center justify-between gap-4 px-4 py-3 text-sm">
      <div>
        <Label htmlFor={id}>{EMAILS[category].label}</Label>
        <p id={`${id}-text`} className="mt-1 text-xs text-foreground-muted">
          {EMAILS[category].description}
        </p>
      </div>
      <Switch
        id={id}
        aria-describedby={`${id}-text`}
        checked={on}
        disabled={busy}
        onCheckedChange={change}
      />
    </li>
  );
}

function RefundDialog({
  payment,
  customerId,
  onClose,
  onSent,
}: {
  payment: Payment;
  customerId: string;
  onClose: () => void;
  onSent: () => void;
}) {
  const left = payment.amount - payment.refundedCents;
  const [amount, setAmount] = useState((left / 100).toFixed(2));
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function send(event: FormEvent) {
    event.preventDefault();
    const cents = Math.round(Number(amount.replace(",", ".")) * 100);
    if (!(cents > 0) || cents > left) {
      setError(`Enter an amount up to ${money(left, payment.token)}.`);
      return;
    }
    setBusy(true);
    setError(null);
    try {
      await portalFetch("refund-requests", {
        customerId,
        paymentId: payment.id,
        amount: cents,
        reason: reason.trim() || undefined,
      });
      onSent();
    } catch (err) {
      setError(errorMessage(err, "Your request was not sent. Please try again."));
      setBusy(false);
    }
  }

  return (
    <Dialog open onOpenChange={() => !busy && onClose()}>
      <DialogContent className="border-border bg-surface-1 sm:max-w-[440px]">
        <form onSubmit={send} className="flex flex-col gap-4">
          <DialogHeader>
            <DialogTitle>Ask for a refund</DialogTitle>
            <DialogDescription>
              {payment.productName}, {formatDate(payment.createdAt)}. The shop decides.
            </DialogDescription>
          </DialogHeader>
          <div className="flex flex-col gap-2">
            <Label htmlFor="refund-amount">Amount in {payment.token}</Label>
            <Input
              id="refund-amount"
              inputMode="decimal"
              value={amount}
              onChange={(event) => setAmount(event.target.value)}
            />
          </div>
          <div className="flex flex-col gap-2">
            <Label htmlFor="refund-reason">Reason (optional)</Label>
            <Input
              id="refund-reason"
              maxLength={500}
              value={reason}
              onChange={(event) => setReason(event.target.value)}
            />
          </div>
          {error && (
            <p role="alert" className="text-sm text-destructive">
              {error}
            </p>
          )}
          <DialogFooter>
            <Button type="button" variant="ghost" onClick={onClose} disabled={busy}>
              Not now
            </Button>
            <Button type="submit" disabled={busy}>
              {busy ? "Sending…" : "Send request"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
