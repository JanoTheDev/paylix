import { env } from "$env/dynamic/private";
import { Paylix } from "@paylix/sdk";

export const paylix = new Paylix({
  apiKey: env.PAYLIX_SECRET_KEY!,
  backendUrl: env.PAYLIX_URL!,
});
