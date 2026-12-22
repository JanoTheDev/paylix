"use client";

import { useState } from "react";
import { ConfirmDialog } from "@/components/paykit";
import { useWorkspace } from "@/components/workspace";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { errorMessage } from "@/lib/error-message";

export function DeleteAccount({ email }: { email: string }) {
  const { leaveTo } = useWorkspace();
  const [typed, setTyped] = useState("");
  const [open, setOpen] = useState(false);

  async function remove() {
    const res = await fetch("/api/user/delete", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ confirmEmail: typed }),
    });
    if (!res.ok) throw new Error(errorMessage(await res.json().catch(() => null), "Could not delete the account."));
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
    </div>
  );
}
