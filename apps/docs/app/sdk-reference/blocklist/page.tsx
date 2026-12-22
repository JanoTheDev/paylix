import type { Metadata } from "next";
import { ApiGroup, P, PageHeading } from "@/components/docs";

export const metadata: Metadata = { title: "Blocklist" };

export default function Page() {
  return (
    <>
      <PageHeading title="Blocklist" description="Who may not pay you." />
      <P>The guide is [Blocklist](/blocklist).</P>
      <ApiGroup group="blocklist" />
    </>
  );
}
