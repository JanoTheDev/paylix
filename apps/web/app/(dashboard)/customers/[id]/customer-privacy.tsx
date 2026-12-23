"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { toast } from "sonner";
import { ConfirmDialog, ExportButton, Section } from "@/components/paykit";
import { useRefresh } from "@/components/refresh";
import { Button } from "@/components/ui/button";
import { send } from "@/lib/send";

/** Export, delete and erase. Only for owners and admins. */
export function CustomerPrivacy({
  id,
  deleted,
  charging,
}: {
  id: string;
  deleted: boolean;
  /** The products of subscriptions that can still charge. */
  charging: string[];
}) {
  const router = useRouter();
  const refresh = useRefresh();
  const [dialog, setDialog] = useState<"delete" | "erase" | null>(null);

  async function remove(erase: boolean) {
    await send("POST", `/api/customers/${id}/delete`, erase ? { erase: true } : {});
    toast.success(erase ? "Personal data erased" : "Customer deleted");
    router.push("/customers");
    refresh();
  }

  return (
    <Section
      title="Personal data"
      description="For a customer who asks what you know about them, or wants to be forgotten."
    >
      <div className="flex flex-wrap gap-2">
        <ExportButton href={`/api/customers/${id}/export`} label="Export personal data" />
        {!deleted && (
          <Button variant="outline" size="sm" onClick={() => setDialog("delete")}>
            Delete customer
          </Button>
        )}
        <Button variant="destructive" size="sm" onClick={() => setDialog("erase")}>
          Erase personal data
        </Button>
      </div>
      <ConfirmDialog
        open={dialog === "delete"}
        onOpenChange={(open) => !open && setDialog(null)}
        title="Delete this customer?"
        description={
          charging.length > 0
            ? `The customer leaves your lists, but this keeps being charged: ${charging.join(", ")}. Cancel it first if it should stop.`
            : "The customer leaves your lists. Payments and invoices stay."
        }
        confirmLabel="Delete customer"
        variant="destructive"
        onConfirm={() => remove(false)}
      />
      <ConfirmDialog
        open={dialog === "erase"}
        onOpenChange={(open) => !open && setDialog(null)}
        title="Erase personal data?"
        description="This cannot be undone. Name, email, phone, country, tax id, wallets, notes and the reasons given for refunds are removed, and open checkouts are closed. Invoices stay as issued and payments keep their public wallet addresses, because you must be able to show your books. Your own customer id stays in webhook events already sent, and your blocklist is not changed."
        confirmLabel="Erase for good"
        variant="destructive"
        onConfirm={() => remove(true)}
      />
    </Section>
  );
}
