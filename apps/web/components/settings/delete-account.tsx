"use client";

import { useState } from "react";
import { ConfirmDialog } from "@/components/paykit";
import { useWorkspace } from "@/components/workspace";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { useConfirmPassword } from "@/components/settings/confirm-password";
import { send } from "@/lib/send";

export function DeleteAccount({ email }: { email: string }) {
  const { leaveTo } = useWorkspace();
  const { confirm, dialog } = useConfirmPassword();
  const [typed, setTyped] = useState("");
  const [open, setOpen] = useState(false);

  async function remove() {
    await confirm((currentPassword) => send("POST", "/api/user/delete", { confirmEmail: typed, currentPassword }));
    leaveTo("/login");
  }

  return (
    <div className="flex flex-col gap-2 sm:flex-row">
      <Input
        id="delete-account"
        aria-label="Your email address, to confirm"
        value={typed}
        onChange={(e) => setTyped(e.target.value)}
        placeholder={email}
        autoComplete="off"
      />
      <Button
        variant="destructive"
        disabled={typed.trim().toLowerCase() !== email.toLowerCase()}
        onClick={() => setOpen(true)}
      >
        Delete account
      </Button>
      <ConfirmDialog
        open={open}
        onOpenChange={setOpen}
        title="Delete your account?"
        description="You leave all your teams and can no longer sign in. The teams and their payments stay. This cannot be undone."
        confirmLabel="Delete account"
        variant="destructive"
        onConfirm={remove}
      />
      {dialog}
    </div>
  );
}
