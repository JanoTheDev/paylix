import type { Metadata } from "next";
import { Callout, List, P, PageHeading, Sample, SectionHeading, Table } from "@/components/docs";

export const metadata: Metadata = { title: "Webhooks" };

export default function Page() {
  return (
    <>
      <PageHeading
        title="Webhooks"
        description="Paylix calls your server when something happens: an order is paid, a renewal fails, a customer cancels. Fulfil orders from here."
      />
      <SectionHeading>Add an endpoint</SectionHeading>
      <P>
        Open **Webhooks** in the dashboard, enter the address and choose the events. Copy the secret: it is shown once.
        With the API:
      </P>
      <Sample file="api/webhooks.ts#createWebhook" />
      <P>
        The address must be public and use https. An endpoint belongs to the mode in which you made it, so make one for
        test and one for live, 20 per mode at most. To try it on your own machine, see [test on your machine](/webhook-testing).
      </P>
      <SectionHeading>Handle events</SectionHeading>
      <Sample file="quickstart/app/api/webhooks/paylix/route.ts" as="app/api/webhooks/paylix/route.ts" />
      <List
        items={[
          "**Check the signature first.** Anyone can post to your address. `parse` checks it and throws when it is wrong: see [verify signatures](/webhook-verification).",
          "**Give it the raw body.** Parsed and rebuilt JSON does not match the signature.",
          "**Do the work once.** The same event can arrive twice: see [retries and duplicates](/webhook-delivery).",
          "**Answer within 10 seconds** with a 2xx status. Put slow work in a queue.",
          "**Skip test events on your live server.** **Send test** signs example data with the live secret as well, and `livemode` is false. The handler accepts those only where `ACCEPT_TEST_EVENTS` is set.",
          "**Ignore events you do not know.** New ones and new fields are added over time.",
        ]}
      />
      <SectionHeading>Which events</SectionHeading>
      <P>
        `payment.confirmed` is enough for one-time orders. For subscriptions add the events that open and close access. The
        [event reference](/webhook-events) has them all.
      </P>
      <Table
        head={["Event", "Access"]}
        rows={[
          ["`subscription.created`, `subscription.trial_started`", "Begins."],
          ["`subscription.cancelled`", "Ends, except with reason `replaced`: that customer changed [plan or wallet](/plan-changes)."],
          ["`subscription.trial_cancelled`, `subscription.trial_conversion_failed`", "Ends. The second also comes when the first charge after a change of plan or wallet fails. No `subscription.cancelled` follows."],
          ["`subscription.past_due`", "Your choice: see [failed payments](/failed-payments)."],
        ]}
      />
      <SectionHeading>Replace the secret</SectionHeading>
      <P>
        Choose **New signing secret** on the endpoint, or call
        [rotateWebhookSecret](/sdk-reference/webhooks#rotateWebhookSecret). For 24 hours events carry a signature of both
        secrets, so nothing is refused while you roll out the new one.
      </P>
      <Callout title="No webhooks for operators">
        Alerts about the server itself, such as a wallet low on gas, go by mail to the operator and not to webhooks. See
        [self-hosting](/self-hosting#watch-it).
      </Callout>
    </>
  );
}
