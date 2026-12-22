import type { Metadata } from "next";
import { Callout, List, P, PageHeading, Sample, SectionHeading } from "@/components/docs";

export const metadata: Metadata = { title: "Blocklist" };

export default function Page() {
  return (
    <>
      <PageHeading
        title="Blocklist"
        description="Keep wallets, email addresses or countries from paying you."
      />
      <P>Open **Blocklist** in the dashboard, or use the API:</P>
      <Sample file="api/blocklist.ts#addBlocklistEntry" />
      <List
        items={[
          "**Wallet**: the full address.",
          "**Email**: one address, or a domain such as `spam.example` for everybody on it. Dots and `+tags` in Gmail addresses do not help to get around it. It is compared with the address typed at the checkout.",
          "**Country**: two letters, compared with the country the buyer enters. The checkout asks for one only when the product has a [tax rate](/tax): without it a blocked country stops nobody.",
        ]}
      />
      <SectionHeading>What a blocked buyer sees</SectionHeading>
      <P>
        A general message that the payment cannot be made. It does not say which entry matched. The code is `blocked`.
        Gifts are refused as well.
      </P>
      <Callout variant="warning" title="It stops new payments only">
        Subscriptions that run go on until you cancel them. A country is what the buyer says it is, so this is no proof of
        where somebody lives. Somebody who calls the contract without the checkout is not stopped either.
      </Callout>
    </>
  );
}
