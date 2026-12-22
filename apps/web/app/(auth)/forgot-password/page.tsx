import Link from "next/link";
import { AuthCard, authLinkClass } from "@/components/auth-card";
import { mailIsSetUp } from "@/lib/account-mail";
import { ForgotForm } from "./forgot-form";

// Whether there is a mail server is known when the server runs, not when it is built.
export const dynamic = "force-dynamic";

export default function ForgotPasswordPage() {
  const footer = (
    <Link href="/login" className={authLinkClass}>
      Back to sign in
    </Link>
  );
  if (!mailIsSetUp()) {
    return (
      <AuthCard
        title="Forgot your password?"
        description="This server cannot send mail. Ask its operator for a link to choose a new password."
        footer={footer}
      />
    );
  }
  return <ForgotForm footer={footer} />;
}
