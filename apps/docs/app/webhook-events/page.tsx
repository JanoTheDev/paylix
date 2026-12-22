import type { Metadata } from "next";
import { WEBHOOK_EVENTS } from "@paylix/config/api-contract";
import { CodeBlock, List, P, PageHeading, SectionHeading, SubsectionHeading, Table } from "@/components/docs";
import { slugify } from "@/lib/slugify";

export const metadata: Metadata = { title: "Event reference" };

const events = Object.entries(WEBHOOK_EVENTS);

export default function Page() {
  return (
    <>
      <PageHeading
        title="Event reference"
        description="Every event with an example of its data. The SDK has a type for each."
      />
      <SectionHeading>What every event looks like</SectionHeading>
      <Table
        head={["Field", "Type", "Description"]}
        rows={[
          ["`id`", "uuid", "The same on every retry and replay. Use it to do the work once."],
          ["`event`", "string", "One of the names below."],
          ["`livemode`", "boolean", "`false` for test mode and for test events."],
          ["`timestamp`", "date", "When it happened, ISO 8601."],
          ["`data`", "object", "Depends on the event."],
        ]}
      />
      <List
        items={[
          "Amounts are in cents unless the event says otherwise: `1000` is 10.00.",
          "`customerId` is your own id for the customer.",
          "`metadata` is what you gave to the checkout.",
          "`interval` is in seconds: 2592000 is 30 days.",
          "Fields without a value are null.",
          "`reason` of `subscription.cancelled` is `requested`, `scheduled`, `past_due_dunning`, `gift_expired`, `cancelled_on_chain` or `replaced`. With `replaced` the customer goes on in a [new subscription](/plan-changes).",
        ]}
      />
      <SectionHeading>Events</SectionHeading>
      <Table
        head={["Event", "When"]}
        rows={events.map(([name, { summary }]) => [`[${name}](#${slugify(name)})`, summary])}
      />
      {events.map(([name, { summary, data }]) => (
        <section key={name}>
          <SubsectionHeading id={slugify(name)}>{name}</SubsectionHeading>
          <P>{summary}</P>
          <CodeBlock language="json">
            {JSON.stringify(
              { id: "0b8f7f0e-3c0f-4a52-8a53-5f0f3f8e2b11", event: name, livemode: true, timestamp: "2026-01-15T12:00:00.000Z", data },
              null,
              2,
            )}
          </CodeBlock>
        </section>
      ))}
    </>
  );
}
