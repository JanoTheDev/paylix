import type { Metadata } from "next";
import { Callout, CodeBlock, P, PageHeading, SectionHeading, Table } from "@/components/docs";

export const metadata: Metadata = { title: "Emails" };

export default function Page() {
  return (
    <>
      <PageHeading
        title="Emails"
        description="Mails that Paylix sends for you, to your customers and to your team. Switch each on or off under Settings, Notifications."
      />
      <SectionHeading>To customers</SectionHeading>
      <Table
        head={["Mail", "When"]}
        rows={[
          ["Invoice", "After each payment."],
          ["Receipt", "After a renewal."],
          ["Subscription started", "After the first payment."],
          ["Renewal reminder", "Three days before a charge, for plans of four weeks or longer."],
          ["Payment failed", "When a renewal fails, with a link to fix it."],
          ["Subscription cancelled", "When it ended."],
          ["Trial started, ending, converted, failed", "Through the [trial](/free-trials)."],
          ["Checkout reminder", "When a buyer left a checkout unpaid."],
          ["Payment request", "When you send a [bill](/payment-requests), and as a reminder."],
        ]}
      />
      <P>
        Mail needs an address: ask for it with `checkoutFields` on the product. Customers can switch reminders and receipts
        off in the mail itself or in the portal.
      </P>
      <P>
        Payment requests and checkout reminders go to people who may not know you. They are only sent when an owner of the
        team has confirmed their own address, under their user settings.
      </P>
      <SectionHeading>To your team</SectionHeading>
      <P>
        Owners and admins hear about a failed renewal, a refund request and a webhook endpoint that keeps failing. A mail
        for each payment is off until you switch it on. About one thing you get at most one mail an hour.
      </P>
      <SectionHeading>Send your own instead</SectionHeading>
      <P>
        Switch a mail off and use the [webhook](/webhook-events) of the same moment. Webhooks and invoices do not depend on
        these switches.
      </P>
      <SectionHeading>Set up the server</SectionHeading>
      <P>Without this no mail leaves the server. A mail that fails is tried again for about a day.</P>
      <CodeBlock language="bash" filename=".env">{`MAIL_DRIVER=smtp                 # or resend, with RESEND_API_KEY
SMTP_HOST=smtp.example.com
SMTP_PORT=587
SMTP_USER=...
SMTP_PASS=...
INVOICE_FROM_EMAIL=billing@example.com
MAIL_FROM=noreply@example.com    # sender of login mails; without it the one above`}</CodeBlock>
      <Callout variant="tip" title="Mail that lands in spam">
        Send from a domain of yours and set SPF, DKIM and DMARC the way your mail provider says.
      </Callout>
    </>
  );
}
