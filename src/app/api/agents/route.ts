import type { NextRequest } from "next/server";
import { requireSession } from "@/server/auth";
import { handle, ok, parseJson, requireSameOrigin } from "@/server/http";
import { getAgentsPageData, registerAgent } from "@/server/services/agent-service";
import { registerAgentSchema } from "@/server/validation";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET() {
  return handle(async () => {
    const session = await requireSession();
    return ok(await getAgentsPageData(session.address));
  });
}

export async function POST(request: NextRequest) {
  return handle(async () => {
    requireSameOrigin(request);
    const session = await requireSession();
    const body = await parseJson(request, registerAgentSchema);
    const result = await registerAgent(session.address, body);
    return ok(result, 201);
  });
}
