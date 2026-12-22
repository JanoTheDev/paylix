/** Settings the server cannot run safely without. */

const MIN_SECRET_LENGTH = 32;

/** The reason a secret cannot be used, or null. Never contains the value. */
function secretProblem(name: string, value: string | undefined): string | null {
  if (!value) return `${name} is not set`;
  // The example value is public: whoever reads it could sign in as anybody.
  if (/^change_?me/i.test(value.trim())) return `${name} still has the example value`;
  if (value.length < MIN_SECRET_LENGTH) {
    return `${name} must be at least ${MIN_SECRET_LENGTH} characters`;
  }
  return null;
}

/** The first of these secrets that is set. Throws when it cannot be used. */
export function readSecret(...names: string[]): string {
  const name = names.find((n) => process.env[n]) ?? names[0];
  const value = process.env[name];
  const problem = secretProblem(name, value);
  if (problem) throw new Error(problem);
  return value as string;
}

/** Everything that must be fixed before this server may take requests. */
export function serverEnvProblems(env: Record<string, string | undefined> = process.env): string[] {
  const problems: string[] = [];
  const auth = secretProblem("BETTER_AUTH_SECRET", env.BETTER_AUTH_SECRET);
  if (auth) problems.push(`${auth}. Make one with: openssl rand -base64 32`);
  for (const name of ["CHECKOUT_TOKEN_SECRET", "PORTAL_TOKEN_SECRET"]) {
    const problem = env[name] ? secretProblem(name, env[name]) : null;
    if (problem) problems.push(`${problem}. Leave it empty to use BETTER_AUTH_SECRET`);
  }
  if (!env.DATABASE_URL) problems.push("DATABASE_URL is not set");
  const url = env.BETTER_AUTH_URL;
  if (!url) {
    problems.push("BETTER_AUTH_URL is not set. Links in mails and checkouts are made from it");
  } else if (!/^https?:\/\/[^/]/i.test(url)) {
    problems.push("BETTER_AUTH_URL must start with http:// or https://");
  }
  return problems;
}
