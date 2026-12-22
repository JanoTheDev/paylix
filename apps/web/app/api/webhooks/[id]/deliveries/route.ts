import { listDeliveries } from "../../list-deliveries";

export async function GET(
  request: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  return listDeliveries(request, (await params).id);
}
