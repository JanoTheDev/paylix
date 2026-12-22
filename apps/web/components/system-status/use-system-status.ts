"use client";

import { useSyncExternalStore } from "react";

export interface ServiceBalance {
  configured: boolean;
  low: boolean;
}

export interface SystemStatus {
  /** `null` while the first poll is still outstanding. */
  indexerOnline: boolean | null;
  relayer: ServiceBalance | null;
  keeper: ServiceBalance | null;
}

const POLL_INTERVAL_MS = 30_000;

const EMPTY: SystemStatus = {
  indexerOnline: null,
  relayer: null,
  keeper: null,
};

// Module-level singleton. `SidebarContent` is mounted twice on mobile-capable
// viewports — once by `Sidebar` and once by `MobileNav` -> `Sheet` — and each
// copy used to run its own timer. Hoisting the poll here means one timer and
// one request no matter how many consumers mount.
let snapshot: SystemStatus = EMPTY;
const listeners = new Set<() => void>();
let timer: ReturnType<typeof setInterval> | null = null;
let inFlight = false;

function sameBalance(a: ServiceBalance | null, b: ServiceBalance | null) {
  if (a === b) return true;
  if (!a || !b) return false;
  return a.configured === b.configured && a.low === b.low;
}

/**
 * Only swap the snapshot when something actually changed. `useSyncExternalStore`
 * compares snapshots by identity, so returning a fresh object every poll would
 * re-render every sidebar every 30 seconds for no reason.
 */
function publish(next: SystemStatus) {
  if (
    next.indexerOnline === snapshot.indexerOnline &&
    sameBalance(next.relayer, snapshot.relayer) &&
    sameBalance(next.keeper, snapshot.keeper)
  ) {
    return;
  }
  snapshot = next;
  for (const listener of listeners) listener();
}

async function refresh() {
  // A slow endpoint must not stack requests on top of each other.
  if (inFlight) return;
  inFlight = true;
  try {
    const res = await fetch("/api/system/status", { cache: "no-store" });
    if (res.ok) publish((await res.json()) as SystemStatus);
  } catch {
    // Offline: keep the last known state and ask again at the next tick.
  } finally {
    inFlight = false;
  }
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  if (listeners.size === 1) {
    void refresh();
    timer = setInterval(() => void refresh(), POLL_INTERVAL_MS);
  }
  return () => {
    listeners.delete(listener);
    if (listeners.size === 0 && timer !== null) {
      clearInterval(timer);
      timer = null;
    }
  };
}

const getSnapshot = () => snapshot;
/** The server has no poll; render the pending state and let the client fill it in. */
const getServerSnapshot = () => EMPTY;

/**
 * Subscribes to the shared system-status poll. Mounting this hook any number
 * of times still yields exactly one timer; the timer stops when the last
 * consumer unmounts.
 */
export function useSystemStatus(): SystemStatus {
  return useSyncExternalStore(subscribe, getSnapshot, getServerSnapshot);
}
