import type { Metadata } from "next";
import { SignIn } from "./sign-in";

export const metadata: Metadata = { title: "Your subscriptions", robots: { index: false } };

export default function PortalSignInPage() {
  return <SignIn />;
}
