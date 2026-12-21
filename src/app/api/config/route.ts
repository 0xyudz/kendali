import { getPublicConfig } from "@/server/config";
import { handle, ok } from "@/server/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET() {
  return handle(async () => ok(getPublicConfig()));
}
