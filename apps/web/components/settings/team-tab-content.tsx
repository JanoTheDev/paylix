"use client";

import { useCallback, useEffect, useState } from "react";
import { InviteForm } from "@/app/(dashboard)/settings/team/invite-form";
import {
  type TeamMember,
  TeamMembersTable,
} from "@/app/(dashboard)/settings/team/members-table";
import {
  type PendingInvite,
  PendingInvitesTable,
} from "@/app/(dashboard)/settings/team/pending-invites-table";
import { ErrorState, FormSection, LoadingState } from "@/components/paykit";
import { DangerZone } from "@/components/settings/danger-zone";
import { ConfirmAddressNotice } from "@/components/settings/confirm-address-notice";
import { errorMessage } from "@/lib/error-message";

interface Team {
  members: TeamMember[];
  pending: PendingInvite[];
  currentUserId: string;
  role: string;
  mailIsSetUp: boolean;
  addressToConfirm: string | null;
  org: { id: string; name: string; slug: string } | null;
}

export function TeamTabContent() {
  const [team, setTeam] = useState<Team | null>(null);
  const [error, setError] = useState("");

  const load = useCallback(async () => {
    setError("");
    try {
      const res = await fetch("/api/settings/team");
      const body = await res.json();
      if (!res.ok) throw body;
      setTeam({
        ...body,
        members: body.members.map((m: TeamMember) => ({ ...m, joinedAt: new Date(m.joinedAt) })),
        pending: body.pending.map((p: PendingInvite) => ({ ...p, expiresAt: new Date(p.expiresAt) })),
      });
    } catch (err) {
      setError(errorMessage(err, "Could not load the team."));
    }
  }, []);

  useEffect(() => {
    load();
  }, [load]);

  if (error) return <ErrorState description={error} onRetry={load} />;
  if (!team) return <LoadingState variant="table" />;
  const canManage = team.role !== "member";

  return (
    <div className="space-y-6">
      {canManage && (
        <FormSection
          title="Invite a teammate"
          description={
            team.mailIsSetUp
              ? "They get a mail with a link to join."
              : "This server cannot send mail. You get a link to pass on yourself."
          }
        >
          {team.addressToConfirm ? (
            <ConfirmAddressNotice
              email={team.addressToConfirm}
              reason="Invitations are mailed in your name, so confirm your own address first."
            />
          ) : (
            <InviteForm mailIsSetUp={team.mailIsSetUp} onInvited={load} />
          )}
        </FormSection>
      )}

      {team.pending.length > 0 && (
        <FormSection
          title="Pending invites"
          description="Not accepted yet. Only the invited address can use its link."
        >
          <PendingInvitesTable rows={team.pending} onChanged={load} />
        </FormSection>
      )}

      <FormSection title="Members" description="Everyone currently in this team.">
        <TeamMembersTable
          rows={team.members}
          currentUserId={team.currentUserId}
          canManage={canManage}
          onChanged={load}
        />
      </FormSection>

      {team.role === "owner" && team.org && (
        <FormSection title="Danger zone" description="Only the owner sees this.">
          <DangerZone
            members={team.members}
            currentUserId={team.currentUserId}
            org={team.org}
            onChanged={load}
          />
        </FormSection>
      )}
    </div>
  );
}
