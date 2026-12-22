import type { Metadata } from "next";
import { Callout, List, P, PageHeading, SectionHeading, Table } from "@/components/docs";

export const metadata: Metadata = { title: "Failed payments" };

export default function Page() {
  return (
    <>
      <PageHeading
        title="Failed payments"
        description="A renewal fails when the wallet holds too little, or when the customer took back the approval. Paylix tells everybody and tries again."
      />
      <Table
        head={["When", "What Paylix does"]}
        rows={[
          ["The renewal is due", "Checks the wallet, then charges. When that is not possible the subscription becomes `past_due`, you get `subscription.past_due`, and the customer gets a mail with a link to fix it."],
          ["24 hours later", "Second try."],
          ["72 hours after that", "Third try."],
          ["168 hours after that", "Last try. When it fails too, the subscription is cancelled on chain and you get `subscription.cancelled`."],
        ]}
      />
      <P>
        As soon as a charge succeeds you get `subscription.charged` and `subscription.reactivated`, and the status is
        `active` again. The missed time is not charged on top.
      </P>
      <SectionHeading>What the customer can do</SectionHeading>
      <List
        items={[
          "Put enough of the token in the wallet. The next try collects it.",
          "Open the [portal](/customer-portal) and choose **Pay now** once the money is there, or **Fix payment** to sign again, also with another wallet.",
          "Add a second wallet as backup. It is charged when the first one cannot pay.",
        ]}
      />
      <SectionHeading>What you can do</SectionHeading>
      <List
        items={[
          "Decide how long a `past_due` customer keeps access. Ending it on `subscription.cancelled` gives them the full eleven days.",
          "Send your own message on `subscription.past_due`. `reason` says why, for example `insufficient_funds`.",
          "Give the period for free with [compCharge](/sdk-reference/subscriptions#compCharge).",
        ]}
      />
      <Callout title="Our fault is not the customer's fault">
        When the network cannot be reached or the server is out of gas, the subscription stays `active` and the charge
        comes later.
      </Callout>
    </>
  );
}
