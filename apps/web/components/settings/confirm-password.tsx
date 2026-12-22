"use client";

import { type FormEvent, type ReactNode, useState } from "react";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { errorMessage } from "@/lib/error-message";

interface Waiting {
  run: (password: string) => Promise<void>;
  cancel: (reason: Error) => void;
}

/**
 * For changes the server may want the password for. `confirm` runs the request.
 * When it throws `password_required`, `dialog` asks and runs it again with the
 * password. Put `dialog` outside of any form: its own would submit that one.
 * The types of the login library do not know `currentPassword`, a spread hides it.
 */
export function useConfirmPassword(): {
  confirm: <T>(run: (password?: string) => Promise<T>) => Promise<T>;
  dialog: ReactNode;
} {
  const [waiting, setWaiting] = useState<Waiting | null>(null);

  async function confirm<T>(run: (password?: string) => Promise<T>): Promise<T> {
    try {
      return await run();
    } catch (err) {
      if ((err as { code?: unknown } | null)?.code !== "password_required") throw err;
      return new Promise<T>((resolve, cancel) =>
        setWaiting({ run: async (password) => resolve(await run(password)), cancel }),
      );
    }
  }

  return {
    confirm,
    dialog: waiting && <PasswordDialog waiting={waiting} onClose={() => setWaiting(null)} />,
  };
}

function PasswordDialog({ waiting, onClose }: { waiting: Waiting; onClose: () => void }) {
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  function cancel() {
    if (busy) return;
    waiting.cancel(new Error("Nothing was changed: your password is needed for this."));
    onClose();
  }

  async function submit(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError("");
    try {
      await waiting.run(password);
      onClose();
    } catch (err) {
      setError(errorMessage(err, "That did not work. Please try again."));
      setBusy(false);
    }
  }

  return (
    <Dialog open onOpenChange={(open) => !open && cancel()}>
      <DialogContent className="border-border bg-surface-1 sm:max-w-[440px]">
        <form onSubmit={submit} className="grid gap-4">
          <DialogHeader>
            <DialogTitle>Confirm it is you</DialogTitle>
            <DialogDescription>
              This changes where payments go, or who can change that. Enter the password of your
              account.
            </DialogDescription>
          </DialogHeader>
          <div className="flex flex-col gap-2">
            <Label htmlFor="confirm-password">Password</Label>
            <Input
              id="confirm-password"
              type="password"
              autoComplete="current-password"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              required
            />
          </div>
          {error && (
            <p role="alert" className="text-sm text-destructive">
              {error}
            </p>
          )}
          <DialogFooter>
            <Button type="button" variant="ghost" onClick={cancel} disabled={busy}>
              Cancel
            </Button>
            <Button type="submit" disabled={busy}>
              {busy ? "Checking…" : "Confirm"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
