import Link from "next/link";
import { AuthCard, authLinkClass } from "@/components/auth-card";
import { ResetForm } from "./reset-form";

export default async function ResetPasswordPage({
  searchParams,
}: {
  searchParams: Promise<{ token?: string | string[] }>;
}) {
  const { token } = await searchParams;
  if (typeof token === "string" && token) return <ResetForm token={token} />;
  return (
    <AuthCard
      title="This link is not complete"
      description="Open the link from the mail again, or ask for a new one."
      footer={
        <Link href="/forgot-password" className={authLinkClass}>
          Ask for a new link
        </Link>
      }
    />
  );
}
