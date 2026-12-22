import { cookies } from "next/headers";
import { IS_MAINNET } from "./chain";

export type PaylixMode = "test" | "live";
export const MODE_COOKIE_NAME = "paylix_mode";

/** The modes this server has a network for. It serves one network, so one mode. */
export const SERVED_MODES: readonly PaylixMode[] = [IS_MAINNET ? "live" : "test"];

/** Pure parser for the cookie value — exported for unit tests. */
export function parseModeCookie(value: string | undefined): PaylixMode {
  return value === "live" ? "live" : "test";
}

/**
 * The dashboard's current mode, from the `paylix_mode` cookie. A mode this
 * server cannot serve counts as not chosen: nothing made in it could be paid.
 */
export async function getDashboardMode(): Promise<PaylixMode> {
  const store = await cookies();
  const chosen = parseModeCookie(store.get(MODE_COOKIE_NAME)?.value);
  return SERVED_MODES.includes(chosen) ? chosen : SERVED_MODES[0];
}

/** Returns the livemode boolean for DB queries. */
export async function getDashboardLivemode(): Promise<boolean> {
  return (await getDashboardMode()) === "live";
}
