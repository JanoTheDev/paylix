import { sendMail } from "@paylix/mailer";
import { config } from "./config";

/**
 * Tells the person who runs this server. Always written to the log, and mailed
 * to OPERATOR_EMAIL when that is set. Never sent to a team: it holds wallet
 * addresses, balances and numbers of every team.
 *
 * Answers false when the mail should have gone out and did not.
 */
export async function alertOperator(
  event: string,
  data: Record<string, unknown>,
): Promise<boolean> {
  const details = JSON.stringify(
    data,
    (_key, value) => (typeof value === "bigint" ? value.toString() : value),
    2,
  );
  console.error(`[Alert] ${event} ${details}`);
  const to = process.env.OPERATOR_EMAIL?.trim();
  if (!to) return true;
  const text = `${event} on ${config.publicAppUrl}\n\n${details}\n`;
  const result = await sendMail({
    to,
    from: config.defaultFromEmail,
    subject: `Paylix alert: ${event}`,
    html: `<pre>${text.replace(/&/g, "&amp;").replace(/</g, "&lt;")}</pre>`,
    text,
  });
  return result.ok || result.notConfigured === true;
}
