import type { Metadata } from "next";
import { List, P, PageHeading, Sample, SectionHeading, Table } from "@/components/docs";

export const metadata: Metadata = { title: "Pause and cancel" };

export default function Page() {
  return (
    <>
      <PageHeading
        title="Pause and cancel"
        description="End a subscription now or when the paid period is over, or hold it for a while."
      />
      <SectionHeading>Cancel</SectionHeading>
      <P>At the end of the period, so the customer keeps what they paid for:</P>
      <Sample file="api/subscriptions.ts#scheduleSubscriptionCancellation" />
      <P>
        The subscription stays `active` until `cancelAt`. You get `subscription.cancel_scheduled` now and
        `subscription.cancelled` then. Until that day it can be undone:
      </P>
      <Sample file="api/subscriptions.ts#resumeSubscriptionSchedule" />
      <P>Or now:</P>
      <Sample file="api/subscriptions.ts#cancelSubscription" />
      <P>
        Paylix cancels on chain and pays the gas. Afterwards nobody can charge the subscription. Nothing is paid back by
        itself: see [refunds](/refunds). A trial ends with
        [cancelTrial](/sdk-reference/subscriptions#cancelTrial).
      </P>
      <SectionHeading>Pause</SectionHeading>
      <Sample file="api/subscriptions.ts#pauseSubscription" />
      <List
        items={[
          "While paused nothing is charged.",
          "After [resumeSubscription](/sdk-reference/subscriptions#resumeSubscription) the next charge comes later by the time it was paused. The one after that follows a full period later.",
          "Only the side that paused can resume. Otherwise the answer is `paused_by_other_party`.",
        ]}
      />
      <SectionHeading>Who can do what</SectionHeading>
      <Table
        head={["Action", "You", "The customer, in the portal"]}
        rows={[
          ["Cancel now", "Yes", "Yes"],
          ["Cancel at period end, and undo it", "Yes", "Yes"],
          ["Pause and resume", "Yes", "Yes"],
          ["Cancel a trial", "Yes", "Yes"],
        ]}
      />
    </>
  );
}
