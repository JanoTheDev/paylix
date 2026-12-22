"use client";

import type { ColumnDef } from "@tanstack/react-table";
import { useState } from "react";
import { toast } from "sonner";
import { ConfirmDialog, CopyIconButton, col, DataTable, EmptyState } from "@/components/paykit";
import { Button } from "@/components/ui/button";
import { authClient } from "@/lib/auth-client";
import { ROLE_LABEL } from "./role-select";

export type PendingInvite = {
  email: string;
  role: string | null;
  expiresAt: Date;
  /** Both null when the server wants a fresh sign-in before it shows them. */
  id: string | null;
  link: string | null;
};

export function PendingInvitesTable({
  rows,
  onChanged,
}: {
  rows: PendingInvite[];
  onChanged: () => void;
}) {
  const [cancelling, setCancelling] = useState<PendingInvite | null>(null);

  async function cancel() {
    if (!cancelling?.id) return;
    const { error } = await authClient.organization.cancelInvitation({ invitationId: cancelling.id });
    if (error) throw error;
    toast.success("Invitation cancelled");
    onChanged();
  }

  const columns: ColumnDef<PendingInvite, unknown>[] = [
    col.text<PendingInvite>("email", "Email"),
    {
      accessorKey: "role",
      header: "Role",
      cell: ({ row }) => (
        <span className="text-foreground-muted">{ROLE_LABEL[row.original.role ?? "member"]}</span>
      ),
    },
    col.date<PendingInvite>("expiresAt", "Expires"),
    {
      id: "actions",
      header: () => <span className="sr-only">Actions</span>,
      cell: ({ row: { original: invite } }) =>
        invite.link ? (
          <div className="flex items-center justify-end gap-1">
            <CopyIconButton value={invite.link} label={`Copy the link for ${invite.email}`} />
            <Button
              variant="ghost"
              size="sm"
              aria-label={`Cancel the invitation for ${invite.email}`}
              onClick={() => setCancelling(invite)}
            >
              Cancel
            </Button>
          </div>
        ) : (
          <p className="text-right text-xs text-foreground-muted">
            Sign in again to copy or cancel it
          </p>
        ),
    },
  ];

  return (
    <>
      <DataTable
        columns={columns}
        data={rows}
        emptyState={<EmptyState title="No pending invites" />}
      />
      <ConfirmDialog
        open={cancelling !== null}
        onOpenChange={(open) => !open && setCancelling(null)}
        title="Cancel this invitation?"
        description={`The link sent to ${cancelling?.email ?? "them"} stops working.`}
        confirmLabel="Cancel invitation"
        cancelLabel="Keep it"
        variant="destructive"
        onConfirm={cancel}
      />
    </>
  );
}
