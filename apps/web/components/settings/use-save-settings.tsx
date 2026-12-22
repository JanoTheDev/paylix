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

type Body = Record<string, unknown>;
interface Waiting {
  body: Body;
  resolve: () => void;
  reject: (reason: Error) => void;
}

class Refused extends Error {
  constructor(
    readonly code: unknown,
    message: string,
  ) {
    super(message);
  }
}

async function send(body: Body): Promise<void> {
  const res = await fetch("/api/settings", {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  if (res.ok) return;
  const answer = await res.json().catch(() => null);
  throw new Refused(answer?.error?.code, errorMessage(answer, "Could not save. Please try again."));
}

/**
 * Saves the fields it is given. `save` throws an error whose message can be
 * shown. When the server asks for the password first, `dialog` asks for it.
 */
export function useSaveSettings(): { save: (body: Body) => Promise<void>; dialog: ReactNode } {
  const [waiting, setWaiting] = useState<Waiting | null>(null);

  async function save(body: Body) {
    try {
      await send(body);
    } catch (err) {
      if (!(err instanceof Refused) || err.code !== "password_required") {
        throw new Error(errorMessage(err, "Could not save. Please try again."));
      }
      await new Promise<void>((resolve, reject) => setWaiting({ body, resolve, reject }));
    }
  }

  return {
    save,
    dialog: waiting && <PasswordDialog waiting={waiting} onClose={() => setWaiting(null)} />,
  };
}

function PasswordDialog({ waiting, onClose }: { waiting: Waiting; onClose: () => void }) {
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  function cancel() {
    if (busy) return;
    waiting.reject(new Error("Nothing was saved: your password is needed for this change."));
    onClose();
  }

  async function submit(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError("");
    try {
      await send({ ...waiting.body, currentPassword: password });
      waiting.resolve();
      onClose();
    } catch (err) {
      setError(errorMessage(err, "Could not save. Please try again."));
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
              You are changing where payments go. Enter the password of your account.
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
              {busy ? "Saving…" : "Save"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
