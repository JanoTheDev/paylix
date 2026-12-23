"use client";

import { useState } from "react";
import { toast } from "sonner";
import {
  CalendarClock,
  CalendarX,
  Gift,
  PauseCircle,
  PlayCircle,
  Trash2,
  Undo2,
} from "lucide-react";
import { ActionMenu, ConfirmDialog } from "@/components/paykit";
import type { ActionItem } from "@/components/paykit";
import { useRefresh } from "@/components/refresh";
import { Field, FormDialog } from "@/app/(dashboard)/form-dialog";
import { errorMessage } from "@/lib/error-message";
import { formatDate } from "@/lib/format";
import { send } from "@/lib/send";

type ActionableStatus = "active" | "paused" | "past_due";

interface Props {
  subscriptionId: string;
  status: ActionableStatus;
  productName?: string | null;
  pausedBy?: string | null;
  isGift?: boolean;
  nextChargeDate: Date | null;
  cancelAtPeriodEnd: boolean;
  /** Only who scheduled the end can take it back. */
  cancelScheduledBy: string | null;
  /** Owners and admins may give a free period and move a charge. */
  canManage: boolean;
}

export function SubscriptionActionsMenu({
  subscriptionId,
  status,
  productName,
  pausedBy,
  isGift,
  nextChargeDate,
  cancelAtPeriodEnd,
  cancelScheduledBy,
  canManage,
}: Props) {
  const refresh = useRefresh();
  const [dialog, setDialog] = useState<"cancel" | "period-end" | "free" | "move" | null>(null);
  const [busy, setBusy] = useState(false);

  /** Throws what went wrong, in words to show. */
  async function post(action: string, body?: unknown) {
    await send("POST", `/api/subscriptions/${subscriptionId}/${action}`, body);
    refresh();
  }

  async function change(action: "pause" | "resume" | "resume-schedule", done: string) {
    if (busy) return;
    setBusy(true);
    try {
      await post(action);
      toast.success(done);
    } catch (err) {
      toast.error(errorMessage(err, "This did not work. Try again."));
    } finally {
      setBusy(false);
    }
  }

  const cancelItem: ActionItem = {
    label: "Cancel subscription",
    icon: <Trash2 className="h-3.5 w-3.5" />,
    variant: "destructive",
    onSelect: () => setDialog("cancel"),
  };

  const customerPaused = pausedBy === "customer";
  // A gift is never charged, and one that ends is not changed any more.
  const goesOn = !isGift && !cancelAtPeriodEnd;
  const items: ActionItem[] = [
    ...(goesOn && status === "active"
      ? [
          {
            label: "Pause subscription",
            icon: <PauseCircle className="h-3.5 w-3.5" />,
            onSelect: () => void change("pause", "Subscription paused"),
            disabled: busy,
          },
        ]
      : []),
    ...(status === "paused"
      ? [
          {
            label: customerPaused ? "Paused by customer" : "Resume subscription",
            icon: <PlayCircle className="h-3.5 w-3.5" />,
            onSelect: () => void change("resume", "Subscription resumed"),
            disabled: customerPaused || busy,
          },
        ]
      : []),
    ...(canManage && goesOn && status === "active"
      ? [
          {
            label: "Move the next charge",
            icon: <CalendarClock className="h-3.5 w-3.5" />,
            onSelect: () => setDialog("move"),
          },
        ]
      : []),
    ...(canManage && goesOn && status !== "paused"
      ? [
          {
            label: "Give a free period",
            icon: <Gift className="h-3.5 w-3.5" />,
            onSelect: () => setDialog("free"),
          },
        ]
      : []),
    ...(cancelAtPeriodEnd
      ? [
          {
            label:
              cancelScheduledBy === "merchant" ? "Keep after this period" : "Ended by the customer",
            icon: <Undo2 className="h-3.5 w-3.5" />,
            onSelect: () => void change("resume-schedule", "The subscription goes on"),
            disabled: busy || cancelScheduledBy !== "merchant",
          },
        ]
      : goesOn && status === "active"
        ? [
            {
              label: "Cancel at the end of the period",
              icon: <CalendarX className="h-3.5 w-3.5" />,
              separatorBefore: true,
              onSelect: () => setDialog("period-end"),
            },
          ]
        : []),
    cancelItem,
  ];
  const close = (open: boolean) => !open && setDialog(null);
  const name = productName ? `"${productName}"` : "This subscription";

  return (
    <>
      <ActionMenu items={items} />
      <ConfirmDialog
        open={dialog === "cancel"}
        onOpenChange={close}
        title="Cancel subscription now?"
        description={
          productName
            ? `Stop charging "${productName}"? The subscription will be cancelled immediately and no further charges will be attempted.`
            : "Stop charging this subscription? It will be cancelled immediately and no further charges will be attempted."
        }
        confirmLabel="Cancel subscription"
        variant="destructive"
        onConfirm={() => post("cancel")}
      />
      <ConfirmDialog
        open={dialog === "period-end"}
        onOpenChange={close}
        title="Cancel at the end of the period?"
        description={`${name} stays active ${nextChargeDate ? `until ${formatDate(nextChargeDate)}` : "until the paid period is over"} and is not charged again. You can take this back until then.`}
        confirmLabel="Cancel at the end"
        variant="destructive"
        onConfirm={() => post("cancel", { when: "period_end" })}
      />
      <ConfirmDialog
        open={dialog === "free"}
        onOpenChange={close}
        title="Give a free period?"
        description="The next charge is skipped and moves one period further. You get no money for that period, and this cannot be taken back."
        confirmLabel="Give it for free"
        onConfirm={() => post("comp-charge")}
      />
      <FormDialog
        open={dialog === "move"}
        onOpenChange={close}
        title="Move the next charge"
        description={nextChargeDate ? `It is planned for ${formatDate(nextChargeDate)}.` : undefined}
        submitLabel="Move it"
        onSubmit={(read) => post("reschedule", { nextChargeDate: `${read("date")}T12:00:00.000Z` })}
      >
        <Field label="New day (UTC)" name="date" type="date" required />
      </FormDialog>
    </>
  );
}
