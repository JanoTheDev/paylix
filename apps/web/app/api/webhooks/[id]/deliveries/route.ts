import { apiRoute } from "@/lib/api-route";
import { listDeliveries } from "../../list-deliveries";

export const GET = apiRoute<{ id: string }>({ allowKey: true }, (request, ctx, { id }) =>
  listDeliveries(request, ctx, id),
);
