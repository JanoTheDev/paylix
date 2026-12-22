import type { Metadata } from "next";
import { Callout, List, P, PageHeading, Sample, SectionHeading, Table } from "@/components/docs";

export const metadata: Metadata = { title: "Retries and duplicates" };

export default function Page() {
  return (
    <>
      <PageHeading
        title="Retries and duplicates"
        description="An event reaches you at least once, also when your server was down for a day. Now and then it reaches you twice."
      />
      <SectionHeading>When Paylix tries again</SectionHeading>
      <P>
        Any answer but 2xx counts as failed, and so does no answer within 10 seconds. Redirects are not followed. There
        are eight tries in about three days:
      </P>
      <Table
        head={["Try", "Wait before it"]}
        rows={[
          ["1", "None"],
          ["2", "1 minute"],
          ["3", "5 minutes"],
          ["4", "30 minutes"],
          ["5", "2 hours"],
          ["6", "12 hours"],
          ["7", "24 hours"],
          ["8", "24 hours"],
        ]}
      />
      <P>
        After the last one Paylix gives up. The event stays in the list, and you can send it again. Owners and admins get
        a mail when an endpoint keeps failing. Test events are not tried again.
      </P>
      <SectionHeading>The same event twice</SectionHeading>
      <P>
        If your answer gets lost, Paylix sends the event again with the same `id`. Save the id in the same database
        transaction as your work, with a unique column, and skip an id you have. An id saved before the work is done
        loses the event when your server stops in between.
      </P>
      <SectionHeading>Order</SectionHeading>
      <P>
        Events can arrive in another order than they happened, above all after a retry. Do not let an older one undo a
        newer one: compare `timestamp`, or read the current state with the API.
      </P>
      <SectionHeading>Look back and send again</SectionHeading>
      <P>
        The endpoint page in the dashboard shows what was sent, what your server answered and when the next try is.
        **Send again** sends an event again, at most ten times a minute per endpoint. With the API:
      </P>
      <Sample file="api/webhooks.ts#listWebhookDeliveries" />
      <Sample file="api/webhooks.ts#replayWebhookDelivery" />
      <Callout title="After a long outage">
        Compare your orders with the payments of that time: [list payments](/sdk-reference/payments#listPayments) takes
        `createdAfter`.
      </Callout>
      <SectionHeading>Events you never see</SectionHeading>
      <List
        items={[
          "An event goes to the endpoints that were subscribed when it happened. Later ones do not get it.",
          "An endpoint that is switched off gets nothing.",
        ]}
      />
    </>
  );
}
