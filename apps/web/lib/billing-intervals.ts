export { intervalToSeconds } from "@paylix/config/billing-intervals";

export function formatInterval(interval: string | null | undefined): string {
  switch (interval) {
    case "minutely":  return "per minute";
    case "weekly":    return "per week";
    case "biweekly":  return "every 2 weeks";
    case "monthly":   return "per month";
    case "quarterly": return "per quarter";
    case "yearly":    return "per year";
    default:          return "";
  }
}
