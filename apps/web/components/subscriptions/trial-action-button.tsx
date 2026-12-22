"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { ConfirmDialog, ActionMenu } from "@/components/paykit";
import type { ActionItem } from "@/components/paykit";
import { Field, FormDialog } from "@/app/(dashboard)/form-dialog";
import { errorMessage } from "@/lib/error-message";
import { send } from "@/lib/send";
import { CalendarPlus, RefreshCw, Trash2 } from "lucide-react";

interface TrialActionButtonProps {
  subscriptionId: string;
  action: "cancel" | "retry";
  productName?: string | null;
  /** Owners and admins may add days to a trial. */
  canManage: boolean;
}

export function TrialActionButton({
  subscriptionId,
  action,
  productName,
  canManage,
}: TrialActionButtonProps) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [extending, setExtending] = useState(false);
  const [busy, setBusy] = useState(false);

  /** Throws what went wrong, in words to show. */
  async function post(path = `${action}-trial`, body?: unknown) {
    await send("POST", `/api/subscriptions/${subscriptionId}/${path}`, body);
    router.refresh();
  }

  if (action === "cancel") {
    const items: ActionItem[] = [
      ...(canManage
        ? [
            {
              label: "Make the trial longer",
              icon: <CalendarPlus className="h-3.5 w-3.5" />,
              onSelect: () => setExtending(true),
            },
          ]
        : []),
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
          onConfirm={() => post()}
        />
        <FormDialog
          open={extending}
          onOpenChange={setExtending}
          title="Make the trial longer"
          description="The first charge moves by as many days."
          submitLabel="Add days"
          onSubmit={(read) => post("extend-trial", { days: Number(read("days")) })}
        >
          <Field label="Days to add" name="days" type="number" required min={1} max={365} step={1} />
        </FormDialog>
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
