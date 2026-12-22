"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { PauseCircle, PlayCircle, Trash2 } from "lucide-react";
import { ActionMenu, ConfirmDialog } from "@/components/paykit";
import type { ActionItem } from "@/components/paykit";
import { errorMessage } from "@/lib/error-message";

type ActionableStatus = "active" | "paused" | "past_due";

interface Props {
  subscriptionId: string;
  status: ActionableStatus;
  productName?: string | null;
  pausedBy?: string | null;
}

export function SubscriptionActionsMenu({ subscriptionId, status, productName, pausedBy }: Props) {
  const router = useRouter();
  const [cancelOpen, setCancelOpen] = useState(false);
  const [busy, setBusy] = useState(false);

  /** Throws what went wrong, in words to show. */
  async function post(action: "pause" | "resume" | "cancel-gasless") {
    const res = await fetch(`/api/subscriptions/${subscriptionId}/${action}`, { method: "POST" });
    if (!res.ok) {
      throw new Error(errorMessage(await res.json().catch(() => null), "This did not work. Try again."));
    }
    router.refresh();
  }

  async function changePause(action: "pause" | "resume", done: string) {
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
    onSelect: () => setCancelOpen(true),
  };

  let items: ActionItem[];
  if (status === "active") {
    items = [
      {
        label: "Pause subscription",
        icon: <PauseCircle className="h-3.5 w-3.5" />,
        onSelect: () => changePause("pause", "Subscription paused"),
        disabled: busy,
      },
      { ...cancelItem, separatorBefore: true },
    ];
  } else if (status === "paused") {
    const customerPaused = pausedBy === "customer";
    items = [
      {
        label: customerPaused ? "Paused by customer" : "Resume subscription",
        icon: <PlayCircle className="h-3.5 w-3.5" />,
        onSelect: () => changePause("resume", "Subscription resumed"),
        disabled: customerPaused || busy,
      },
      { ...cancelItem, separatorBefore: true },
    ];
  } else {
    items = [cancelItem];
  }

  return (
    <>
      <ActionMenu items={items} />
      <ConfirmDialog
        open={cancelOpen}
        onOpenChange={setCancelOpen}
        title="Cancel subscription?"
        description={
          productName
            ? `Stop charging "${productName}"? The subscription will be cancelled immediately and no further charges will be attempted.`
            : "Stop charging this subscription? It will be cancelled immediately and no further charges will be attempted."
        }
        confirmLabel="Cancel subscription"
        variant="destructive"
        onConfirm={() => post("cancel-gasless")}
      />
    </>
  );
}
