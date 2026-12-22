import { randomUUID } from "node:crypto";
import { createElement } from "react";
import { createDb } from "@paylix/db/client";
import { config } from "./config";
import { enqueueEmail, registerEmailKind } from "./emails/outbox";

const db = createDb(config.databaseUrl);

/**
 * Tells the person who runs this server: in the log, and by mail when
 * OPERATOR_EMAIL is set. Never a team: it holds wallet addresses, balances and
 * numbers of every team. The mail waits in the outbox until the mail server
 * takes it.
 */
export async function alertOperator(event: string, data: Record<string, unknown>): Promise<void> {
  const details = JSON.stringify(
    data,
    (_key, value) => (typeof value === "bigint" ? value.toString() : value),
    2,
  );
  console.error(`[Alert] ${event} ${details}`);
  const to = process.env.OPERATOR_EMAIL?.trim();
  if (!to) return;
  await enqueueEmail(db, {
    kind: "operator-alert",
    dedupeKey: `operator-alert:${randomUUID()}`,
    recipient: to,
    data: { event, details },
  });
}

registerEmailKind("operator-alert", {
  async prepare(row) {
    if (!row.recipient) return { skip: "nobody to send to" };
    const { event, details } = row.data;
    return {
      mail: {
        to: row.recipient,
        subject: `Paylix alert: ${event}`,
        body: createElement(
          "pre",
          { style: { whiteSpace: "pre-wrap" } },
          `${event} on ${config.publicAppUrl}\n${row.createdAt.toISOString()}\n\n${details}`,
        ),
      },
    };
  },
});
