import type { Metadata } from "next";
import { List, P, PageHeading, SectionHeading, Table } from "@/components/docs";

export const metadata: Metadata = { title: "Team and roles" };

export default function Page() {
  return (
    <>
      <PageHeading
        title="Team and roles"
        description="Everything in Paylix belongs to a team. Invite people under Settings, Team, and give each a role."
      />
      <Table
        head={["Can", "Owner", "Admin", "Member"]}
        rows={[
          ["See payments, customers and subscriptions", "Yes", "Yes", "Yes"],
          ["Manage products, coupons, checkout links, payment links and payment requests", "Yes", "Yes", "Yes"],
          ["Pause and cancel subscriptions, make portal links", "Yes", "Yes", "Yes"],
          ["Download the [CSV files](/csv-export), personal data of all customers included", "Yes", "Yes", "Yes"],
          ["Record refunds, decide refund requests", "Yes", "Yes", "No"],
          ["Give gifts and free periods, extend trials, move charge dates", "Yes", "Yes", "No"],
          ["Manage API keys, webhooks and the blocklist", "Yes", "Yes", "No"],
          ["Delete a customer, or download everything about one", "Yes", "Yes", "No"],
          ["Change the payout wallet and settings", "Yes", "Yes", "No"],
          ["Invite and remove people", "Yes", "Yes", "No"],
          ["Hand over or delete the team", "Yes", "No", "No"],
        ]}
      />
      <P>An [API key](/api-keys) acts as an admin, without the parts about keys, people, settings and wallets.</P>
      <P>
        15 minutes after signing in, some steps ask for your password again: a new or rotated key, a new webhook endpoint,
        its address or its secret, the payout wallet, inviting an admin, changing a role, and deleting the team or your
        account.
      </P>
      <SectionHeading>Invitations</SectionHeading>
      <List
        items={[
          "The invited person gets a mail with a link that works for 7 days.",
          "If the server sends no mail, you see the link and pass it on yourself. Treat it like a password.",
          "They sign in or register with the invited address.",
        ]}
      />
      <SectionHeading>More than one team</SectionHeading>
      <P>
        One login can be in several teams; switch at the top of the menu. Teams share nothing: not products, not
        customers, not payout wallets. One person can start 10 teams a day.
      </P>
    </>
  );
}
