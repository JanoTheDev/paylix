import type { Metadata } from "next";
import { List, P, PageHeading, SectionHeading } from "@/components/docs";

export const metadata: Metadata = { title: "Branding" };

export default function Page() {
  return (
    <>
      <PageHeading
        title="Branding"
        description="Put your name and logo on mails, invoices and the pages your customers see."
      />
      <P>Open **Settings, Business Profile**. An owner or admin can change it.</P>
      <List
        items={[
          "**Legal name**: at the top of mails and invoices.",
          "**Logo**: the address of an image, starting with https.",
          "**Support email**: where customers can ask questions.",
          "**Address, country and tax id**: on invoices. The country also decides about [reverse charge](/tax#businesses-in-other-eu-countries).",
          "**Invoice footer**: a line of your own, for example payment terms.",
          "**Invoice prefix**: the start of invoice numbers.",
        ]}
      />
      <SectionHeading>When it changes</SectionHeading>
      <P>
        Mails use what is set when they are sent. An issued [invoice](/invoices) keeps the details it was made with. Fields
        you leave empty are left out.
      </P>
    </>
  );
}
