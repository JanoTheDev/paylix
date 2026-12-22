import { getDeployments, type Deployment } from "@paylix/config/deployments";

export const deployments: Deployment[] = getDeployments();

/**
 * Required string env var. Fails at boot with a clear message instead of
 * surfacing as an obscure "connection string undefined" error deep inside a
 * payment handler.
 */
function requireEnv(name: string): string {
  const value = process.env[name];
  if (!value || value.trim() === "") {
    throw new Error(
      `[Config] ${name} is required but was not set. Add it to the indexer environment.`,
    );
  }
  return value.trim();
}

/**
 * Numeric env var that must parse to a finite integer >= 0. `parseInt` alone
 * yields NaN for garbage input, and NaN silently degrades every consumer:
 * `setTimeout(fn, NaN)` fires immediately (tight loop) and `BigInt(NaN)` throws
 * at module load.
 */
export function parseNonNegativeIntEnv(name: string, fallback: number): number {
  const raw = process.env[name];
  if (raw === undefined || raw.trim() === "") return fallback;
  const parsed = Number(raw.trim());
  if (!Number.isInteger(parsed) || parsed < 0) {
    throw new Error(
      `[Config] ${name} must be an integer >= 0, got "${raw}"`,
    );
  }
  return parsed;
}

/** Same as parseNonNegativeIntEnv but rejects 0 (chunk sizes, intervals). */
export function parsePositiveIntEnv(name: string, fallback: number): number {
  const value = parseNonNegativeIntEnv(name, fallback);
  if (value === 0) {
    throw new Error(`[Config] ${name} must be an integer > 0, got "0"`);
  }
  return value;
}

/** Accepts a key with or without 0x, and says which setting is wrong, never its value. */
export function parsePrivateKey(name: string, value: string): `0x${string}` {
  const hex = value.trim().replace(/^0x/i, "");
  if (!/^[0-9a-fA-F]{64}$/.test(hex)) {
    throw new Error(`[Config] ${name} is not a private key: expected 64 hex characters`);
  }
  return `0x${hex}`;
}

// Shared config applies across every deployment.
export const config = {
  databaseUrl: requireEnv("DATABASE_URL"),
  keeperPrivateKey: parsePrivateKey("KEEPER_PRIVATE_KEY", requireEnv("KEEPER_PRIVATE_KEY")),
  relayerPrivateKey: process.env.RELAYER_PRIVATE_KEY?.trim()
    ? parsePrivateKey("RELAYER_PRIVATE_KEY", process.env.RELAYER_PRIVATE_KEY)
    : undefined,
  publicAppUrl: process.env.PUBLIC_APP_URL ?? "http://localhost:3000",
  defaultFromEmail: process.env.INVOICE_FROM_EMAIL ?? "invoices@paylix.local",
};
