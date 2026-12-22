import type { Metadata } from "next";
import { mailIsSetUp } from "@/lib/account-mail";
import { SignIn } from "./sign-in";

export const metadata: Metadata = { title: "Your subscriptions", robots: { index: false } };

export const dynamic = "force-dynamic";

export default function PortalSignInPage() {
  return <SignIn canMail={mailIsSetUp()} />;
}
