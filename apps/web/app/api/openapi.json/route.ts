import { NextResponse } from "next/server";
import { buildOpenApi } from "@/lib/openapi";

// The same for everybody, so it is built once, at build time.
export const dynamic = "force-static";

export function GET() {
  return NextResponse.json(buildOpenApi(), {
    // API explorers run on other sites; there is nothing private in here.
    headers: { "Access-Control-Allow-Origin": "*" },
  });
}
