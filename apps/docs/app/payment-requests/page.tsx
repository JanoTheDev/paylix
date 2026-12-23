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
        Give the `customerId` of a customer you have, or a `recipientEmail`. The API gives the link in the answer to this
        call only, so keep it if you send it yourself. The dashboard shows it again.
      </P>
      <SectionHeading>Amounts</SectionHeading>
      <P>
        `unitAmount` is a whole number in the token's smallest unit, like a [price](/products#prices). Tax is added when
        you give `taxRateBps`. A request is in one token on one network, for at least one cent, and takes no coupon.
      </P>
      <SectionHeading>What happens to it</SectionHeading>
      <Table
        head={["Status", "Meaning"]}
        rows={[
          ["`open`", "Can be paid, also after the due date."],
          ["`paid`", "Paid and confirmed. `payment_request.paid` was sent and `paymentId` is set."],
          ["`void`", "You withdrew it. It can no longer be paid. While a payment is on its way it cannot be withdrawn: 409 `invalid_state`."],
        ]}
      />
      <List
        items={[
          "With `sendEmail` Paylix mails the bill. When the server sends no mail, you switched these mails off, or no owner of the team has confirmed their own address, the answer is 409 `invalid_state` and no bill is made. Then create it without and send the link yourself.",
          "`dueAt` is an exact moment, so give the end of the day.",
          "The recipient gets a reminder three days before the due date and one the day after it, in days of UTC. Set `remindersEnabled` to false for none.",
          "Change an open bill in the dashboard. Buyers who have the old amount open start again.",
          "The invoice carries the name and address of the bill.",
          "Match the payment to your own records with the `paymentRequestId` in the event.",
        ]}
      />
    </>
  );
}
