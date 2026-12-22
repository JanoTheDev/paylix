import { headers } from "next/headers";
import Link from "next/link";
import { redirect } from "next/navigation";
import { AuthCard, authLinkClass } from "@/components/auth-card";
import { assertMaySignUp, NO_SIGN_UP } from "@/lib/account-rules";
import { auth } from "@/lib/auth";
import { type AuthSearch, readAuthSearch } from "../landing";
import { RegisterForm } from "./register-form";

export default async function RegisterPage({ searchParams }: { searchParams: AuthSearch }) {
  const { target, email, query } = await readAuthSearch(searchParams);
  if (await auth.api.getSession({ headers: await headers() })) redirect(target);

  const allowed = await assertMaySignUp(email, target).then(
    () => true,
    () => false,
  );
  const footer = (
    <>
      Already have an account?{" "}
      <Link href={`/login${query}`} className={authLinkClass}>
        Sign in
      </Link>
    </>
  );
  if (!allowed) return <AuthCard title="Registration is closed" description={NO_SIGN_UP} footer={footer} />;
  return <RegisterForm target={target} email={email} footer={footer} />;
}
