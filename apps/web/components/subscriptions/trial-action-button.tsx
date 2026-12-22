"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { ConfirmDialog, ActionMenu } from "@/components/paykit";
import type { ActionItem } from "@/components/paykit";
import { errorMessage } from "@/lib/error-message";
import { RefreshCw, Trash2 } from "lucide-react";

interface TrialActionButtonProps {
  subscriptionId: string;
  action: "cancel" | "retry";
  productName?: string | null;
}

export function TrialActionButton({
  subscriptionId,
  action,
  productName,
}: TrialActionButtonProps) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);

  /** Throws what went wrong, in words to show. */
  async function post() {
    const res = await fetch(`/api/subscriptions/${subscriptionId}/${action}-trial`, {
      method: "POST",
    });
    if (!res.ok) {
      throw new Error(errorMessage(await res.json().catch(() => null), "This did not work. Try again."));
    }
    router.refresh();
  }

  if (action === "cancel") {
    const items: ActionItem[] = [
      {
        label: "Cancel trial",
        icon: <Trash2 className="h-3.5 w-3.5" />,
        variant: "destructive",
        onSelect: () => setOpen(true),
      },
    ];

    return (
      <>
        <ActionMenu items={items} />
        <ConfirmDialog
          open={open}
          onOpenChange={setOpen}
          title="Cancel trial?"
          description={
            productName
              ? `No charges have been made. Cancelling now ends the "${productName}" trial immediately.`
              : "No charges have been made. Cancelling now ends the trial immediately."
          }
          confirmLabel="Cancel trial"
          variant="destructive"
          onConfirm={post}
        />
      </>
    );
  }

  async function handleRetry() {
    setBusy(true);
    try {
      await post();
      toast.success("The first payment is tried again within a minute");
    } catch (err) {
      toast.error(errorMessage(err, "This did not work. Try again."));
    } finally {
      setBusy(false);
    }
  }

  const items: ActionItem[] = [
    {
      label: busy ? "Retrying…" : "Retry conversion",
      icon: <RefreshCw className="h-3.5 w-3.5" />,
      onSelect: handleRetry,
      disabled: busy,
    },
  ];

  return <ActionMenu items={items} />;
}
