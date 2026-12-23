"use client";

import { useState } from "react";
import { toast } from "sonner";
import type { TeamMember } from "@/app/(dashboard)/settings/team/members-table";
import { ConfirmDialog, FormRow } from "@/components/paykit";
import { useConfirmPassword } from "@/components/settings/confirm-password";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { useWorkspace } from "@/components/workspace";
import { authClient } from "@/lib/auth-client";
import { errorMessage } from "@/lib/error-message";

/** For the owner only. */
export function DangerZone({
  members,
  currentUserId,
  org,
  onChanged,
}: {
  members: TeamMember[];
  currentUserId: string;
  org: { id: string; name: string; slug: string };
  onChanged: () => void;
}) {
  const { leaveTo } = useWorkspace();
  const { confirm, dialog } = useConfirmPassword();
  const [transferTo, setTransferTo] = useState("");
  const [typed, setTyped] = useState("");
  const [asking, setAsking] = useState<"transfer" | "delete" | null>(null);

  const others = members.filter((m) => m.userId !== currentUserId);
  const next = others.find((m) => m.memberId === transferTo);
  const phrase = `delete ${org.slug}`;

  async function transfer() {
    const me = members.find((m) => m.userId === currentUserId);
    if (!next || !me) return;
    const failed = await confirm(async (currentPassword) => {
      const give = (memberId: string, role: "owner" | "member") =>
        authClient.organization.updateMemberRole({ memberId, role, ...{ currentPassword } });
      const promoted = await give(next.memberId, "owner");
      if (promoted.error) throw promoted.error;
      const stepped = await give(me.memberId, "member").catch((err: unknown) => ({ error: err }));
      return stepped.error;
    });
    if (!failed) {
      // Every page was made for an owner, so all of them load anew.
      leaveTo("/settings");
      return;
    }
    toast.warning(
      `${next.email} is an owner now, but you still are one too: ${errorMessage(failed, "your own role could not be changed.")}`,
    );
    setTransferTo("");
    onChanged();
  }

  async function remove() {
    await confirm(async (currentPassword) => {
      const { error } = await authClient.organization.delete({ organizationId: org.id, ...{ currentPassword } });
      if (error) throw error;
    });
    leaveTo("/onboarding");
  }

  return (
    <div className="space-y-6">
      <FormRow
        label="Transfer ownership"
        htmlFor="transfer-member"
        description="Make another member the owner. You become a regular member."
      >
        {others.length === 0 ? (
          <p className="text-sm text-foreground-muted">There is nobody else in this team yet.</p>
        ) : (
          <div className="flex flex-col gap-2 sm:flex-row">
            <Select value={transferTo} onValueChange={setTransferTo}>
              <SelectTrigger id="transfer-member" className="w-full sm:flex-1">
                <SelectValue placeholder="Select member…" />
              </SelectTrigger>
              <SelectContent>
                {others.map((m) => (
                  <SelectItem key={m.memberId} value={m.memberId}>
                    {m.email ?? "—"}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            <Button variant="outline" onClick={() => setAsking("transfer")} disabled={!next}>
              Transfer
            </Button>
          </div>
        )}
      </FormRow>

      <FormRow
        label="Delete team"
        htmlFor="delete-confirm"
        description={`Type "${phrase}" to confirm.`}
      >
        <div className="flex flex-col gap-2 sm:flex-row">
          <Input
            id="delete-confirm"
            value={typed}
            onChange={(e) => setTyped(e.target.value)}
            placeholder={phrase}
            autoComplete="off"
            className="font-mono"
          />
          <Button
            variant="destructive"
            onClick={() => setAsking("delete")}
            disabled={typed !== phrase}
          >
            Delete
          </Button>
        </div>
      </FormRow>

      <ConfirmDialog
        open={asking === "transfer"}
        onOpenChange={(open) => !open && setAsking(null)}
        title={`Make ${next?.email ?? "them"} the owner?`}
        description="They get full control, including deleting the team. Only they can give it back to you."
        confirmLabel="Transfer ownership"
        variant="destructive"
        onConfirm={transfer}
      />
      <ConfirmDialog
        open={asking === "delete"}
        onOpenChange={(open) => !open && setAsking(null)}
        title={`Delete ${org.name}?`}
        description="Its products, customers, payments, subscriptions and API keys are deleted with it. This cannot be undone."
        confirmLabel="Delete team"
        variant="destructive"
        onConfirm={remove}
      />
      {dialog}
    </div>
  );
}
