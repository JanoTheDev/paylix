import { createElement } from "react";
import { BrandedEmail, EmailButton, EMPTY_BRANDING } from "./branding";

export interface MerchantNoticeEmailProps {
  title: string;
  lines: string[];
  more: number;
  url: string;
  settingsUrl: string;
}

export function MerchantNoticeEmail(props: MerchantNoticeEmailProps) {
  return createElement(
    BrandedEmail,
    { branding: EMPTY_BRANDING },
    createElement("h1", { style: { fontSize: 18 } }, props.title),
    createElement(
      "ul",
      { style: { paddingLeft: 20, overflowWrap: "anywhere" } },
      props.lines.map((line, i) => createElement("li", { key: i }, line)),
    ),
    props.more > 0 ? createElement("p", null, `And ${props.more} more.`) : null,
    createElement(EmailButton, { href: props.url }, "Open dashboard"),
    createElement(
      "p",
      { style: { color: "#6b7280", fontSize: 12 } },
      "You get this as an owner or admin of the team. ",
      createElement(
        "a",
        { href: props.settingsUrl, style: { color: "#6b7280" } },
        "Change notifications",
      ),
    ),
  );
}
