import type { Metadata } from "next";
import { List, P, PageHeading, Sample, SectionHeading, Table } from "@/components/docs";

export const metadata: Metadata = { title: "Payment requests" };

export default function Page() {
  return (
    <>
      <PageHeading
        title="Payment requests"
        description="Send one person a bill: your own lines, an amount, a due date and a link to pay. No product needed."
      />
      <Sample file="api/payment-requests.ts#createPaymentRequest" />
      <P>
        Give a `customerId` or a `recipientEmail`. The link is in the answer to this call and nowhere else, so keep it
        if you send it yourself.
      </P>
      <SectionHeading>Amounts</SectionHeading>
      <P>
        `unitAmount` is a whole number in the token's smallest unit, like a [price](/products#prices). Tax is added when
        you give `taxRateBps`. A request is in one token on one network.
      </P>
      <SectionHeading>What happens to it</SectionHeading>
      <Table
        head={["Status", "Meaning"]}
        rows={[
          ["`open`", "Can be paid, also after the due date."],
          ["`paid`", "Paid and confirmed. `payment_request.paid` was sent and `paymentId` is set."],
          ["`void`", "You withdrew it. It can no longer be paid."],
        ]}
      />
      <List
        items={[
          "With `sendEmail` Paylix mails the bill, if the server can send mail.",
          "With `remindersEnabled` the recipient is reminded of an open bill.",
          "Match the payment to your own records with the `paymentRequestId` in the event.",
        ]}
      />
    </>
  );
}
