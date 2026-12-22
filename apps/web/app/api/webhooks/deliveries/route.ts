import { apiError } from "@/lib/api-error";
import { apiRoute } from "@/lib/api-route";
import { isUuid } from "../../_shared/pagination";
import { listDeliveries } from "../list-deliveries";

/** Every event sent to the team, over all endpoints or `webhook_id` alone. */
export const GET = apiRoute({ allowKey: true }, async (request, ctx) => {
  const webhookId = new URL(request.url).searchParams.get("webhook_id") ?? undefined;
  if (webhookId !== undefined && !isUuid(webhookId)) {
    return apiError("validation_failed", "webhook_id must be a webhook id", 400);
  }
  return listDeliveries(request, ctx, webhookId);
});
