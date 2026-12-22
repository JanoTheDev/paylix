import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { auth } from "@/lib/auth";
import { assertMaySignUp } from "@/lib/account-rules";
import { type AuthSearch, readAuthSearch } from "../landing";
import { LoginForm } from "./login-form";

export default async function LoginPage({ searchParams }: { searchParams: AuthSearch }) {
  const { target, invited, email, query } = await readAuthSearch(searchParams);
  if (await auth.api.getSession({ headers: await headers() })) redirect(target);
  const open = assertMaySignUp("", null).then(
    () => true,
    () => false,
  );
  return (
    <LoginForm target={target} email={email} query={query} canSignUp={invited || (await open)} />
  );
}
