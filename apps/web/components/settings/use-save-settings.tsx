"use client";

import type { ReactNode } from "react";
import { useConfirmPassword } from "@/components/settings/confirm-password";
import { errorMessage } from "@/lib/error-message";

type Body = Record<string, unknown>;

async function send(body: Body): Promise<void> {
  const res = await fetch("/api/settings", {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  if (res.ok) return;
  const answer = await res.json().catch(() => null);
  throw answer?.error ?? answer;
}

/**
 * Saves the fields it is given. `save` throws an error whose message can be
 * shown. When the server asks for the password first, `dialog` asks for it.
 */
export function useSaveSettings(): { save: (body: Body) => Promise<void>; dialog: ReactNode } {
  const { confirm, dialog } = useConfirmPassword();
  return {
    save: (body) =>
      confirm((currentPassword) => send({ ...body, currentPassword })).catch((err: unknown) => {
        throw new Error(errorMessage(err, "Could not save. Please try again."));
      }),
    dialog,
  };
}
