/**
 * People with real accounts: the real login library against a real Postgres.
 * Only Next's request scope is replaced. Needs TEST_DATABASE_URL, see setup.ts.
 */
import { randomUUID } from "node:crypto";
import { createDb } from "@paylix/db/client";
import { session } from "@paylix/db/schema";
import { eq } from "drizzle-orm";
import { vi } from "vitest";

export const TEST_DB = process.env.TEST_DATABASE_URL ?? "";
if (process.env.CI && !TEST_DB) {
  throw new Error("TEST_DATABASE_URL is not set: these tests must not be skipped in CI");
}

const state = vi.hoisted(() => {
  Object.assign(process.env, {
    DATABASE_URL: process.env.TEST_DATABASE_URL ?? "postgres://unused:unused@127.0.0.1:1/unused",
    NEXT_PUBLIC_NETWORK: "base-sepolia",
    BETTER_AUTH_SECRET: "a-test-secret-that-is-long-enough-000000",
    BETTER_AUTH_URL: "http://localhost:3000",
  });
  return { headers: new Headers(), mails: [] as Mail[], mailFails: false };
});
export interface Mail {
  to: string;
  from: string;
  subject: string;
  text: string;
  html: string;
}

vi.mock("next/headers", () => ({
  headers: async () => state.headers,
  cookies: async () => ({ get: () => undefined }),
}));
vi.mock("@paylix/mailer", async (original) => ({
  ...(await original<typeof import("@paylix/mailer")>()),
  sendMail: async (mail: Mail) => {
    if (state.mailFails) return { ok: false, error: "refused" };
    state.mails.push(mail);
    return { ok: true, id: "test" };
  },
}));

export const db = createDb(process.env.DATABASE_URL!);
export const PASSWORD = "correct horse battery";
export const mail = {
  to: (address: string) => state.mails.filter((m) => m.to === address),
  fail: (value: boolean) => {
    state.mailFails = value;
  },
};

let addresses = 0;
type Handler = (request: Request, context: { params: Promise<never> }) => Promise<Response>;

/** A browser: keeps its cookies, and has an address of its own. */
export class Person {
  cookies = new Map<string, string>();
  ip = `203.0.${Math.floor(++addresses / 250)}.${addresses % 250}`;
  constructor(
    readonly email = `p-${randomUUID()}@example.com`,
    public password = PASSWORD,
  ) {}

  private headers(extra: Record<string, string> = {}) {
    return new Headers({
      "content-type": "application/json",
      origin: "http://localhost:3000",
      "x-forwarded-for": this.ip,
      cookie: [...this.cookies].map(([name, value]) => `${name}=${value}`).join("; "),
      ...extra,
    });
  }

  /** A request to the login library, through the app's own route. */
  // biome-ignore lint/suspicious/noExplicitAny: every endpoint answers something else
  async auth(path: string, body?: unknown, extra?: Record<string, string>): Promise<{ status: number; body: any; headers: Headers }> {
    const { GET, POST } = await import("@/app/api/auth/[...all]/route");
    const request = new Request(`http://localhost:3000/api/auth${path}`, {
      method: body === undefined ? "GET" : "POST",
      headers: this.headers(extra),
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const res = await (body === undefined ? GET : POST)(request);
    for (const cookie of res.headers.getSetCookie()) {
      const [, name, value] = /^([^=]+)=([^;]*)/.exec(cookie) ?? [];
      if (/max-age=0/i.test(cookie)) this.cookies.delete(name);
      else this.cookies.set(name, value);
    }
    return { status: res.status, body: await res.json().catch(() => null), headers: res.headers };
  }

  signUp(extra: Record<string, unknown> = {}) {
    return this.auth("/sign-up/email", { email: this.email, password: this.password, name: "Someone", ...extra });
  }
  signIn(password = this.password) {
    return this.auth("/sign-in/email", { email: this.email, password });
  }
  signOut() {
    return this.auth("/sign-out", {});
  }
  async session() {
    return (await this.auth("/get-session")).body as null | {
      user: { id: string; email: string; emailVerified: boolean };
      session: { activeOrganizationId: string | null };
    };
  }
  async makeTeam(name = "Team"): Promise<string> {
    const { body } = await this.auth("/organization/create", { name, slug: `t-${randomUUID()}` });
    return body.id;
  }

  /** One of the app's own routes, as this person. */
  // biome-ignore lint/suspicious/noExplicitAny: every route has its own params and answer
  async call(handler: (request: Request, context: any) => Promise<Response>, options: { method?: string; body?: unknown; params?: Record<string, string>; headers?: Record<string, string> } = {}): Promise<{ status: number; body: any }> {
    state.headers = this.headers(options.headers);
    const request = new Request("http://localhost:3000/api/x", {
      method: options.method ?? (options.body === undefined ? "GET" : "POST"),
      headers: state.headers,
      body: options.body === undefined ? undefined : JSON.stringify(options.body),
    });
    const res = await (handler as Handler)(request, {
      params: Promise.resolve(options.params ?? {}) as Promise<never>,
    });
    return { status: res.status, body: await res.json().catch(() => null) };
  }
}

/** As if this person signed in an hour ago. */
export async function age(person: Person): Promise<void> {
  const userId = (await person.session())?.user.id as string;
  await db.update(session).set({ createdAt: new Date(Date.now() - 3_600_000) }).where(eq(session.userId, userId));
}

export async function someone(): Promise<Person> {
  const person = new Person();
  const { status, body } = await person.signUp();
  if (status !== 200) throw new Error(`sign-up refused: ${status} ${JSON.stringify(body)}`);
  return person;
}
