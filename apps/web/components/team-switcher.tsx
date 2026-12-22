"use client";
import Link from "next/link";
import { authClient } from "@/lib/auth-client";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { useWorkspace } from "@/components/workspace";
import { Check, ChevronDown, Plus } from "lucide-react";

async function saveTeam(organizationId: string) {
  const { error } = await authClient.organization.setActive({ organizationId });
  if (error) throw new Error("Could not switch the team. Please try again.");
}

export function TeamSwitcher({ onNavigate }: { onNavigate?: () => void }) {
  const { teams, teamId, switching, switchTo } = useWorkspace();
  const active = teams.find((team) => team.id === teamId);

  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        aria-label={`Team: ${active?.name ?? "none"}. Switch team`}
        disabled={switching}
        className="flex w-full items-center justify-between gap-2 rounded-md border border-border bg-surface-1 px-3 py-2 text-sm text-foreground hover:bg-surface-2 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-50"
      >
        <span className="truncate">{active?.name ?? "No team"}</span>
        <ChevronDown className="h-4 w-4 shrink-0 text-foreground-muted" />
      </DropdownMenuTrigger>
      <DropdownMenuContent className="w-56 bg-surface-1 border-border shadow-lg">
        {teams.map((team) => (
          <DropdownMenuItem
            key={team.id}
            onSelect={() => {
              if (team.id !== teamId) switchTo(() => saveTeam(team.id));
            }}
          >
            <span className="flex-1 truncate">{team.name}</span>
            {team.id === teamId && (
              <>
                <Check className="h-4 w-4 text-primary" />
                <span className="sr-only">(current team)</span>
              </>
            )}
          </DropdownMenuItem>
        ))}
        <DropdownMenuSeparator />
        <DropdownMenuItem asChild>
          <Link href="/settings/team/new" onClick={onNavigate}>
            <Plus className="mr-2 h-4 w-4" />
            Create team
          </Link>
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
