import { isUuid } from "../../_shared/pagination";
import { apiError } from "@/lib/api-error";
import { listDeliveries } from "../list-deliveries";

/** Every event sent to the team, over all endpoints or `webhook_id` alone. */
export async function GET(request: Request) {
  const webhookId = new URL(request.url).searchParams.get("webhook_id") ?? undefined;
  if (webhookId !== undefined && !isUuid(webhookId)) {
    return apiError("validation_failed", "webhook_id must be a webhook id", 400);
  }
  return listDeliveries(request, webhookId);
}
