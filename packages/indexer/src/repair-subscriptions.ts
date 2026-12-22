/**
 * Compares every subscription with the chain and corrects status and dates.
 *
 *   pnpm --filter @paylix/indexer repair            shows what is wrong
 *   pnpm --filter @paylix/indexer repair --apply    corrects it
 *
 * The chain is right. Periods nobody charged are waived: a date is set to the
 * chain's next one, never back into the past, and nothing is charged here.
 */
import { pathToFileURL } from "node:url";
import { and, asc, eq, gt, inArray, isNotNull, isNull, ne, or, sql } from "drizzle-orm";
import { createDb } from "@paylix/db/client";
import { auditLogs, payments, subscriptions, type Subscription } from "@paylix/db/schema";
import { config } from "./config";
import { getAccess } from "./billing";
import { findRoute, readSubscription, type ChainSubscription } from "./chain-subscription";
import { errorText } from "./error-text";
import { cancelOnChain, claim, finishCancel, leaseIsFree, markPastDue } from "./keeper";
import { checkIntentCompatibility } from "./trial-converter";

const db = createDb(config.databaseUrl);
const HOUR_MS = 3_600_000;
const PAGE = 100;
/** Rows of one page read from the chain at the same time. */
const PARALLEL = 10;

export interface Finding {
  id: string;
  organizationId: string;
  problem: string;
  /** What --apply does, or null when a person has to decide. */
  fix: string | null;
}

interface Planned extends Finding {
  apply?: () => Promise<void>;
}

const day = (date: Date | null) => date?.toISOString() ?? "none";

/** A free period or a moved date is on purpose, and its days stay added for good. They live only in our database. */
async function movedOnPurpose(sub: Subscription): Promise<boolean> {
  const [entry] = await db
    .select({ id: auditLogs.id })
    .from(auditLogs)
    .where(
      and(
        eq(auditLogs.resourceId, sub.id),
        inArray(auditLogs.action, ["subscription.charge_comped", "subscription.rescheduled", "subscription.resumed"]),
      ),
    )
    .limit(1);
  if (entry) return true;
  // The entry of a free period can be missing, its payment of zero is not.
  const [free] = await db
    .select({ id: payments.id })
    .from(payments)
    .where(and(eq(payments.customerId, sub.customerId), eq(payments.productId, sub.productId), sql`${payments.metadata}->>'comped' = 'true'`))
    .limit(1);
  return free !== undefined;
}

/**
 * May our date be replaced by the chain's? An older version counted renewals
 * twice, which is off by whole periods, apart from the time the first payment
 * took to be seen. Any other lead was given by somebody, and not every pause
 * left a note, so taking it back would charge the customer early.
 */
async function mayMoveDate(sub: Subscription, chain: ChainSubscription): Promise<boolean> {
  if (await movedOnPurpose(sub)) return false;
  const ahead = (sub.nextChargeDate?.getTime() ?? 0) - chain.nextChargeDate.getTime();
  return ahead <= 0 || ahead % (Number(chain.interval) * 1000) < HOUR_MS;
}

async function compare(sub: Subscription, chain: ChainSubscription): Promise<Planned[]> {
  const found: Planned[] = [];
  const add = (problem: string, fix: string | null, apply?: () => Promise<void>) =>
    found.push({ id: sub.id, organizationId: sub.organizationId, problem, fix, apply });
  // Whatever the keeper or the listener does meanwhile wins.
  const set = (values: Partial<typeof subscriptions.$inferInsert>) => async () => {
    await db
      .update(subscriptions)
      .set(values)
      .where(
        and(
          eq(subscriptions.id, sub.id),
          eq(subscriptions.status, sub.status),
          isNull(subscriptions.lastChargeTxHash),
          leaseIsFree(),
        ),
      );
  };

  if (chain.status === "none") {
    add(`${sub.onChainId} is not on the contract`, null);
    return found;
  }
  if (sub.amount === null) {
    add("amount per period unknown", `amount ${chain.amount}`, async () => {
      await db.update(subscriptions).set({ amount: chain.amount }).where(eq(subscriptions.id, sub.id));
    });
  }

  if (sub.status === "cancelled") {
    if (chain.status !== "cancelled") {
      add("cancelled here, but the chain still lets it be charged", "cancel on the chain", async () => {
        // biome-ignore lint/style/noNonNullAssertion: found before this row was read
        const route = findRoute(sub.networkKey, sub.contractAddress)!;
        const access = await getAccess(route);
        if (!access?.relayer) throw new Error("the relayer key of this contract is needed to cancel");
        const row = await claim(sub.id, and(eq(subscriptions.status, "cancelled"), leaseIsFree()));
        if (row) await cancelOnChain(route, access, row, "requested");
      });
    }
    return found;
  }
  if (chain.status === "cancelled") {
    add(`${sub.status} here, cancelled on the chain`, "cancelled", () =>
      finishCancel(sub, "cancelled_on_chain"),
    );
    return found;
  }
  // Sent and not recorded yet: the listener finishes this one.
  if (sub.lastChargeTxHash) return found;

  const now = Date.now();
  const next = chain.nextChargeDate;
  const paidUp = next.getTime() > now;
  if (chain.status === "past_due") {
    if (sub.status !== "active" || paidUp || sub.cancelRequestedAt || sub.cancelAtPeriodEnd) return found;
    // Newer contracts also say past due while a subscription is held for a pause
    // or a cancel, and the keeper charges it when our date comes. On version 1
    // our date can be ahead because an unpaid renewal was once taken for paid.
    // biome-ignore lint/style/noNonNullAssertion: found before this row was read
    const access = await getAccess(findRoute(sub.networkKey, sub.contractAddress)!);
    if (!access) throw new Error("the contract's version is not readable");
    if (access.isOld || (sub.nextChargeDate?.getTime() ?? 0) <= now) {
      add("active here, past due on the chain", "past due, customer and merchant are told", () => markPastDue(sub));
    }
    return found;
  }
  const dates = {
    nextChargeDate: next,
    currentPeriodStart: new Date(next.getTime() - Number(chain.interval) * 1000),
    currentPeriodEnd: next,
  };
  if (sub.status === "past_due" && paidUp) {
    if (!(await mayMoveDate(sub, chain))) {
      add(`past due here, paid on the chain until ${day(next)}; its date was moved`, null);
      return found;
    }
    add("past due here, paid on the chain", `active, next charge ${day(next)}`, set({
      ...dates,
      status: "active",
      pastDueSince: null,
      chargeFailureCount: 0,
      lastChargeError: null,
      lastChargeAttemptAt: null,
    }));
    return found;
  }
  // Due on the chain: the keeper charges it once at our date, the rest is waived.
  if (sub.status !== "active" || !paidUp) return found;
  if (Math.abs((sub.nextChargeDate?.getTime() ?? 0) - next.getTime()) < 60_000) return found;
  const problem = `next charge ${day(sub.nextChargeDate)} here, ${day(next)} on the chain`;
  if (!(await mayMoveDate(sub, chain))) {
    add(`${problem}; moved (free period, new date or pause)`, null);
  } else {
    add(problem, `next charge ${day(next)}`, set(dates));
  }
  return found;
}

/** Trials that cannot become a subscription: the buyer has to sign again. */
function checkTrial(sub: Subscription): Planned[] {
  const signature = checkIntentCompatibility(sub);
  const deadline = (sub.pendingPermitSignature?.permit.deadline ?? 0) * 1000;
  const problem = !signature.replayable
    ? signature.detail
    : deadline <= (sub.trialEndsAt?.getTime() ?? 0)
      ? "the signature expires before the trial ends"
      : null;
  if (!problem) return [];
  return [
    {
      id: sub.id,
      organizationId: sub.organizationId,
      problem: `trial until ${day(sub.trialEndsAt)} cannot convert: ${problem}`,
      fix: null,
    },
  ];
}

async function inspect(sub: Subscription): Promise<Planned[]> {
  if (sub.status === "trialing") return checkTrial(sub);
  const failed = (problem: string) => [
    { id: sub.id, organizationId: sub.organizationId, problem, fix: null },
  ];
  const route = findRoute(sub.networkKey, sub.contractAddress);
  if (!route) return failed(`contract ${sub.contractAddress} on ${sub.networkKey} is not configured here`);
  try {
    return await compare(sub, await readSubscription(route, BigInt(sub.onChainId as string)));
  } catch (err) {
    return failed(`could not be read: ${errorText(err)}`);
  }
}

export async function repairSubscriptions(options: {
  apply: boolean;
  report?: (finding: Finding & { failed?: string }) => void;
}): Promise<{ checked: number; findings: Finding[]; failed: number }> {
  const findings: Finding[] = [];
  let checked = 0;
  let failed = 0;
  let after = "00000000-0000-0000-0000-000000000000";
  for (;;) {
    const rows = await db
      .select()
      .from(subscriptions)
      .where(
        and(
          gt(subscriptions.id, after),
          eq(subscriptions.isGift, false),
          or(
            and(
              isNotNull(subscriptions.onChainId),
              ne(subscriptions.status, "expired"),
              // The Solana service keeps its own rows in this table.
              sql`${subscriptions.networkKey} not like 'solana%'`,
            ),
            eq(subscriptions.status, "trialing"),
          ),
        ),
      )
      .orderBy(asc(subscriptions.id))
      .limit(PAGE);
    for (let i = 0; i < rows.length; i += PARALLEL) {
      const group = await Promise.all(rows.slice(i, i + PARALLEL).map(inspect));
      for (const { apply, ...finding } of group.flat()) {
        findings.push(finding);
        let problem: string | undefined;
        if (options.apply && apply) {
          await apply().catch((err) => {
            failed++;
            problem = errorText(err);
          });
        }
        options.report?.({ ...finding, failed: problem });
      }
    }
    checked += rows.length;
    if (rows.length < PAGE) return { checked, findings, failed };
    after = rows[rows.length - 1].id;
  }
}

async function main() {
  const apply = process.argv.includes("--apply");
  console.log(apply ? "Correcting subscriptions." : "Dry run: nothing is changed. Add --apply to correct.");
  const { checked, findings, failed } = await repairSubscriptions({
    apply,
    report: ({ id, organizationId, problem, fix, failed: why }) =>
      console.log(`${organizationId} ${id}: ${problem} -> ${why ? `FAILED: ${why}` : (fix ?? "look at it yourself")}`),
  });
  const open = findings.filter((f) => f.fix === null).length;
  console.log(`${checked} checked, ${findings.length - open} to correct, ${open} to look at, ${failed} failed.`);
  if (failed > 0) process.exitCode = 1;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main()
    .catch((err) => {
      console.error(errorText(err));
      process.exitCode = 1;
    })
    // Not process.exit(): on Windows Node dies with a wrong exit code when
    // connections are still closing. Without the database it ends by itself.
    .finally(() => db.$client.end());
}
