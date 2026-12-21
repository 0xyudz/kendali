import type { NextRequest } from "next/server";
import { handle, ok } from "@/server/http";
import { authenticateAgentRequest } from "@/server/services/agent-service";
import { getActionForAgent, reconcileAndDescribe } from "@/server/services/action-service";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  return handle(async () => {
    const { agent } = await authenticateAgentRequest(request);
    const { id } = await params;
    const action = await getActionForAgent(id, agent.id);
    const result = await reconcileAndDescribe(action);
    return ok(result);
  });
}
