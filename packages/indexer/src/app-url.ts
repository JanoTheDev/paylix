import { config } from "./config";

/** A link into the web app, whether or not PUBLIC_APP_URL ends with a slash. */
export function appUrl(path: string): string {
  return config.publicAppUrl.replace(/\/+$/, "") + path;
}
