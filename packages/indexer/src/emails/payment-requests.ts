import { createElement } from "react";
import { getToken, type NetworkKey } from "@paylix/config/networks";
import { createDb } from "@paylix/db/client";
import { hasConfirmedOwner } from "@paylix/db/confirmed-owner";
import { paymentRequestPath } from "@paylix/db/payment-request-link";
import { paymentRequests } from "@paylix/db/schema";
import { and, eq, gt, isNotNull, isNull, lt, type SQL, sql } from "drizzle-orm";
import { formatUnits } from "viem";
import { appUrl } from "../app-url";
import { config } from "../config";
import { formatDate } from "./customer-emails";
import { loadEmailBranding } from "./load-branding";
import { isNotificationEnabled } from "./notifications-enabled";
import { enqueueEmail, registerEmailKind } from "./outbox";
import { PaymentRequestEmail } from "./payment-request";

const db = createDb(config.databaseUrl);
const DAY_MS = 86_400_000;

/** The web app writes the first one when the merchant sends the bill. */
const SENT = "payment-request";
const DUE = "payment-request-due";
const OVERDUE = "payment-request-overdue";

/** One reminder three days before the due date and one the day after it, in days of UTC. */
export async function collectPaymentRequestReminders(): Promise<void> {
  const now = Date.now();
  const today = now - (now % DAY_MS);
  const { dueAt, dueReminderSentAt, overdueReminderSentAt } = paymentRequests;
  await remind(DUE, { dueReminderSentAt: new Date(now) }, [
    isNull(dueReminderSentAt),
    gt(dueAt, new Date(now)),
    lt(dueAt, new Date(today + 4 * DAY_MS)),
  ]);
  await remind(OVERDUE, { overdueReminderSentAt: new Date(now) }, [
    isNull(overdueReminderSentAt),
    lt(dueAt, new Date(today)),
    // After a long standstill nobody wants to hear about last month.
    gt(dueAt, new Date(now - 15 * DAY_MS)),
  ]);
}

async function remind(
  kind: typeof DUE | typeof OVERDUE,
  mark: Partial<typeof paymentRequests.$inferInsert>,
  when: SQL[],
): Promise<void> {
  const isDue = and(
    eq(paymentRequests.status, "open"),
    eq(paymentRequests.remindersEnabled, true),
    isNotNull(paymentRequests.recipientEmail),
    // Not right behind the bill itself.
    sql`coalesce(${paymentRequests.sentAt}, ${paymentRequests.createdAt}) < now() - interval '1 day'`,
    ...when,
  );
  const rows = await db
    .select({ id: paymentRequests.id })
    .from(paymentRequests)
    .where(isDue)
    .limit(500);
  for (const { id } of rows) {
    await db.transaction(async (tx) => {
      const [bill] = await tx
        .update(paymentRequests)
        .set(mark)
        .where(and(eq(paymentRequests.id, id), isDue))
        .returning();
      if (!bill) return;
      await enqueueEmail(tx, {
        kind,
        // A bill that got another due date is reminded of that one too.
        dedupeKey: `${kind}:${id}:${bill.dueAt?.toISOString()}`,
        organizationId: bill.organizationId,
        data: { requestId: id },
      });
    });
  }
}

function units(amount: bigint, networkKey: string, symbol: string): string {
  const { decimals } = getToken(networkKey as NetworkKey, symbol);
  const [whole, fraction = ""] = formatUnits(amount, decimals).split(".");
  return `${whole}.${fraction.padEnd(2, "0")} ${symbol}`;
}

for (const kind of [SENT, DUE, OVERDUE]) {
  registerEmailKind(kind, {
    async prepare(row) {
      const [bill] = await db
        .select()
        .from(paymentRequests)
        .where(eq(paymentRequests.id, String(row.data.requestId)));
      if (bill?.status !== "open") return { skip: "the bill is no longer open" };
      if (!bill.recipientEmail) return { skip: "the bill has no mail address" };
      if (kind !== SENT && !bill.remindersEnabled) return { skip: "reminders were switched off" };
      if (!(await isNotificationEnabled(bill.organizationId, "paymentRequest"))) {
        return { skip: "switched off by the merchant" };
      }
      if (!(await hasConfirmedOwner(db, bill.organizationId))) return { skip: "no owner has confirmed an address" };
      const secret = process.env.BETTER_AUTH_SECRET;
      const path = secret && paymentRequestPath(bill, secret);
      if (!path) return { skip: "BETTER_AUTH_SECRET is missing or is not the web app's" };

      const branding = await loadEmailBranding(bill.organizationId);
      const from = branding.legalName ? ` from ${branding.legalName}` : "";
      const amountLabel = units(bill.amount, bill.networkKey, bill.tokenSymbol);
      const dueDate = bill.dueAt && formatDate(bill.dueAt);
      const title = `${bill.livemode ? "" : "[Test] "}${
        kind === SENT
          ? `Your bill${from}: ${amountLabel}`
          : kind === DUE
            ? `Reminder: your bill${from} is due on ${dueDate}`
            : `Reminder: your bill${from} was due on ${dueDate}`
      }`;
      return {
        mail: {
          to: bill.recipientEmail,
          replyTo: branding.supportEmail,
          subject: title,
          body: createElement(PaymentRequestEmail, {
            title,
            test: !bill.livemode,
            recipientName: bill.recipientName,
            lines: bill.lines.map(
              (line) =>
                `${line.quantity > 1 ? `${line.quantity} × ` : ""}${line.description}: ${units(
                  BigInt(line.unitAmount) * BigInt(line.quantity),
                  bill.networkKey,
                  bill.tokenSymbol,
                )}`,
            ),
            taxLabel: bill.taxAmount
              ? `${bill.taxLabel ?? "Tax"}: ${units(bill.taxAmount, bill.networkKey, bill.tokenSymbol)}`
              : null,
            amountLabel,
            dueDate,
            note: bill.note,
            url: appUrl(path),
            branding,
          }),
        },
      };
    },
    async settled(tx, row, outcome) {
      if (kind !== SENT || outcome.status !== "sent") return;
      await tx
        .update(paymentRequests)
        .set({ sentAt: new Date() })
        .where(eq(paymentRequests.id, String(row.data.requestId)));
    },
  });
}
