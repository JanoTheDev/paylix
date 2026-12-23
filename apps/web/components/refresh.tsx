"use client";

import { useRouter } from "next/navigation";
import {
  createContext,
  type ReactNode,
  useCallback,
  useContext,
  useEffect,
  useReducer,
  useTransition,
} from "react";

const Context = createContext<() => void>(() => {});

/**
 * Loads the data of this page anew. Use this and not `router.refresh()`: the
 * React inside Next 15 can miss that the answer has arrived, and then the old
 * data stays until something else on the page changes.
 */
export const useRefresh = () => useContext(Context);

/** In the root layout, so it goes on when the dialog that asked has closed. */
export function RefreshProvider({ children }: { children: ReactNode }) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const [, change] = useReducer((n: number) => n + 1, 0);

  // Any change makes React look again; this one draws nothing.
  useEffect(() => {
    if (!pending) return;
    const timer = setInterval(change, 200);
    return () => clearInterval(timer);
  }, [pending]);

  const refresh = useCallback(() => start(() => router.refresh()), [router]);
  return <Context value={refresh}>{children}</Context>;
}
