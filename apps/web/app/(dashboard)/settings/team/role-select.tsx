"use client";

import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";

/** The roles that can be given. An owner is made by transferring the team. */
export type TeamRole = "member" | "admin";

export const ROLE_LABEL: Record<string, string> = { owner: "Owner", admin: "Admin", member: "Member" };

export function RoleSelect({
  label,
  value,
  onChange,
  disabled,
}: {
  label: string;
  value: TeamRole;
  onChange: (role: TeamRole) => void;
  disabled?: boolean;
}) {
  return (
    <Select value={value} onValueChange={(role) => onChange(role as TeamRole)} disabled={disabled}>
      <SelectTrigger aria-label={label} className="w-full sm:w-[120px]">
        <SelectValue />
      </SelectTrigger>
      <SelectContent>
        <SelectItem value="member">{ROLE_LABEL.member}</SelectItem>
        <SelectItem value="admin">{ROLE_LABEL.admin}</SelectItem>
      </SelectContent>
    </Select>
  );
}
