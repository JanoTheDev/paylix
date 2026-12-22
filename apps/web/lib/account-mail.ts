import { renderString, sendMail } from "@paylix/mailer";

/** Without a mail server everything works except mail: links are then shown on screen. */
export const mailIsSetUp = () => Boolean(process.env.MAIL_DRIVER);

export const appUrl = (path: string) =>
  (process.env.BETTER_AUTH_URL || "http://localhost:3000").replace(/\/+$/, "") + path;

const HTML = `<!doctype html>
<html>
  <head><meta charset="utf-8" /><title>{{heading}}</title></head>
  <body style="margin:0;padding:0;background:#f5f5f5;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Arial,sans-serif;color:#0f172a;">
    <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#f5f5f5;padding:32px 16px;">
      <tr><td align="center">
        <table role="presentation" width="520" cellpadding="0" cellspacing="0" style="max-width:100%;background:#ffffff;border-radius:12px;padding:32px;">
          <tr><td style="font-size:14px;color:#64748b;padding-bottom:8px;">Paylix</td></tr>
          <tr><td style="font-size:22px;font-weight:600;padding-bottom:16px;">{{heading}}</td></tr>
          <tr><td style="font-size:15px;line-height:1.6;color:#334155;padding-bottom:24px;">{{text}}</td></tr>
          <tr><td style="padding-bottom:24px;"><a href="{{url}}" style="display:inline-block;background:#06d6a0;color:#07070a;text-decoration:none;padding:12px 20px;border-radius:8px;font-weight:600;">{{button}}</a></td></tr>
          <tr><td style="font-size:13px;color:#64748b;padding-bottom:8px;">{{note}}</td></tr>
          <tr><td style="font-size:12px;color:#94a3b8;word-break:break-all;">If the button doesn't work, paste this link into your browser:<br />{{url}}</td></tr>
        </table>
      </td></tr>
    </table>
  </body>
</html>`;
const TEXT = "{{heading}}\n\n{{text}}\n\n{{button}}: {{url}}\n\n{{note}}\n";

/** A mail with one thing to do. Never throws; says whether the mail server took it. */
export async function sendAccountMail(
  to: string,
  content: { heading: string; text: string; button: string; url: string; note: string },
): Promise<boolean> {
  const result = await sendMail({
    to,
    from: process.env.MAIL_FROM || process.env.INVOICE_FROM_EMAIL || "Paylix <noreply@paylix.dev>",
    subject: content.heading,
    html: renderString(HTML, content),
    text: renderString(TEXT, content),
  });
  if (!result.ok) console.error("[account-mail] not sent:", result.error);
  return result.ok;
}
