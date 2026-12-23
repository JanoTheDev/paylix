"use client";

import { usePathname } from "next/navigation";
import {
  createContext,
  type ReactNode,
  useContext,
  useEffect,
  useRef,
  useState,
} from "react";
import { toast } from "sonner";
import { LoadingState, PageShell } from "@/components/paykit";
import { sectionOf } from "@/components/nav-items";
import { useRefresh } from "@/components/refresh";
import { errorMessage } from "@/lib/error-message";
import type { OrgRole } from "@/lib/require-active-org";

export interface WorkspaceInfo {
  mode: "test" | "live";
  /** Can this server also serve the other mode? */
  canSwitchMode: boolean;
  teamId: string;
  teams: { id: string; name: string }[];
  /** What the user may do in this team. */
  role: OrgRole;
  user: { name: string; email: string };
}

interface WorkspaceContext extends WorkspaceInfo {
  switching: boolean;
  /** Runs the change, then loads the dashboard anew. `change` throws when it fails. */
  switchTo: (change: () => Promise<void>) => Promise<void>;
  /** A full page load, which drops every page kept from before, here and in other tabs. */
  leaveTo: (path: string) => void;
}

const Context = createContext<WorkspaceContext | null>(null);

export function useWorkspace(): WorkspaceContext {
  const value = useContext(Context);
  if (!value) throw new Error("useWorkspace is only available in the dashboard");
  return value;
}

const CHANNEL = "paylix-workspace";

/**
 * The team, mode and user everything in the dashboard belongs to. Whoever
 * changes one of them goes through here, so that no row of the old team, mode
 * or user is ever shown under the name of the new one.
 */
export function Workspace({
  children,
  ...info
}: WorkspaceInfo & { children: ReactNode }) {
  const pathname = usePathname();
  const refresh = useRefresh();
  const identity = `${info.user.email}:${info.teamId}:${info.mode}`;
  const [switching, setSwitching] = useState(false);
  const tabs = useRef<BroadcastChannel | null>(null);

  useEffect(() => {
    // The session is shared, so a switch in one tab changes them all. Every tab
    // says what it shows when it opens, because a team can also change outside
    // the menu: an accepted invitation, a login. `null` is a tab that leaves.
    const channel = new BroadcastChannel(CHANNEL);
    tabs.current = channel;
    channel.onmessage = ({ data }) => {
      if (data !== identity) window.location.assign(sectionOf(window.location.pathname));
    };
    channel.postMessage(identity);
    // The Back button can bring a page back exactly as it was left.
    const onShow = (event: PageTransitionEvent) => {
      if (event.persisted) window.location.reload();
    };
    window.addEventListener("pageshow", onShow);
    return () => {
      channel.close();
      window.removeEventListener("pageshow", onShow);
    };
  }, [identity]);

  function leaveTo(path: string) {
    tabs.current?.postMessage(null);
    setSwitching(true);
    window.location.assign(path);
  }

  async function switchTo(change: () => Promise<void>) {
    setSwitching(true);
    try {
      await change();
      leaveTo(sectionOf(pathname));
    } catch (err) {
      // No answer: the server may have switched all the same.
      if (err instanceof TypeError) return leaveTo(sectionOf(pathname));
      setSwitching(false);
      refresh();
      toast.error(errorMessage(err, "Could not switch. Please try again."));
    }
  }

  return (
    <Context value={{ ...info, switching, switchTo, leaveTo }}>
      {children}
    </Context>
  );
}

/** The page, or a skeleton from the click on a switch until the new page is there. */
export function WorkspacePage({ children }: { children: ReactNode }) {
  const { switching } = useWorkspace();
  if (!switching) return children;
  return (
    <PageShell>
      <LoadingState variant="table" />
    </PageShell>
  );
}
