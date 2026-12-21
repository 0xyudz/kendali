import type { NextRequest } from "next/server";
import { handle, ok } from "@/server/http";
import { authenticateAgentRequest } from "@/server/services/agent-service";
import { buildAgentProfile } from "@/server/services/payment-service";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(request: NextRequest) {
  return handle(async () => {
    const { agent } = await authenticateAgentRequest(request);
    const profile = await buildAgentProfile(agent);
    return ok(profile);
  });
}
