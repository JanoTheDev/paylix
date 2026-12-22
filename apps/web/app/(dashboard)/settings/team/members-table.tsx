"use client";

import type { ColumnDef } from "@tanstack/react-table";
import { useState } from "react";
import { toast } from "sonner";
import { ConfirmDialog, col, DataTable, EmptyState } from "@/components/paykit";
import { useConfirmPassword } from "@/components/settings/confirm-password";
import { Button } from "@/components/ui/button";
import { authClient } from "@/lib/auth-client";
import { errorMessage } from "@/lib/error-message";
import { ROLE_LABEL, RoleSelect, type TeamRole } from "./role-select";

export type TeamMember = {
  memberId: string;
  role: string;
  joinedAt: Date;
  userId: string | null;
  name: string | null;
  email: string | null;
};

export function TeamMembersTable({
  rows,
  currentUserId,
  canManage,
  onChanged,
}: {
  rows: TeamMember[];
  currentUserId: string;
  canManage: boolean;
  onChanged: () => void;
}) {
  const [removing, setRemoving] = useState<TeamMember | null>(null);
  const [busy, setBusy] = useState(false);
  const { confirm, dialog } = useConfirmPassword();

  // Owners change through "Transfer ownership" only.
  const editable = (m: TeamMember) => canManage && m.userId !== currentUserId && m.role !== "owner";

  async function setRole(m: TeamMember, role: TeamRole) {
    setBusy(true);
    try {
      await confirm(async (currentPassword) => {
        const { error } = await authClient.organization.updateMemberRole({
          memberId: m.memberId,
          role,
          ...{ currentPassword },
        });
        if (error) throw error;
      });
      toast.success(`${m.email} is now ${role === "admin" ? "an admin" : "a member"}`);
    } catch (err) {
      toast.error(errorMessage(err, "Could not change the role. Please try again."));
    }
    setBusy(false);
    onChanged();
  }

  async function remove() {
    if (!removing) return;
    const { error } = await authClient.organization.removeMember({ memberIdOrEmail: removing.memberId });
    if (error) throw error;
    toast.success(`${removing.email} was removed`);
    onChanged();
  }

  const columns: ColumnDef<TeamMember, unknown>[] = [
    col.text<TeamMember>("name", "Name"),
    col.text<TeamMember>("email", "Email", { muted: true }),
    {
      accessorKey: "role",
      header: "Role",
      cell: ({ row: { original: m } }) =>
        editable(m) ? (
          <RoleSelect
            label={`Role of ${m.email}`}
            value={m.role === "admin" ? "admin" : "member"}
            onChange={(role) => setRole(m, role)}
            disabled={busy}
          />
        ) : (
          <span className="text-foreground-muted">{ROLE_LABEL[m.role] ?? m.role}</span>
        ),
    },
    col.date<TeamMember>("joinedAt", "Joined"),
    ...(canManage
      ? [
          {
            id: "remove",
            header: () => <span className="sr-only">Remove</span>,
            cell: ({ row: { original: m } }) =>
              editable(m) && (
                <div className="flex justify-end">
                  <Button
                    variant="ghost"
                    size="sm"
                    aria-label={`Remove ${m.email}`}
                    onClick={() => setRemoving(m)}
                  >
                    Remove
                  </Button>
                </div>
              ),
          } satisfies ColumnDef<TeamMember, unknown>,
        ]
      : []),
  ];

  return (
    <>
      {dialog}
      <DataTable
        columns={columns}
        data={rows}
        emptyState={<EmptyState title="No members" description="No members in this team yet." />}
      />
      <ConfirmDialog
        open={removing !== null}
        onOpenChange={(open) => !open && setRemoving(null)}
        title={`Remove ${removing?.email ?? "this member"}?`}
        description="They lose access to this team at once. API keys they made keep working."
        confirmLabel="Remove"
        variant="destructive"
        onConfirm={remove}
      />
    </>
  );
}
