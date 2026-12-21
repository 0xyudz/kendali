import type { NextRequest } from "next/server";
import { handle, ok, parseJson } from "@/server/http";
import { authenticateAgentRequest } from "@/server/services/agent-service";
import { getActionForAgent, submitAction } from "@/server/services/action-service";
import { submitActionSchema } from "@/server/validation";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  return handle(async () => {
    const { agent } = await authenticateAgentRequest(request);
    const { id } = await params;
    const body = await parseJson(request, submitActionSchema);
    const action = await getActionForAgent(id, agent.id);
    const result = await submitAction(action, body.signedXdr, {
      expectedSigner: agent.stellarAddress,
    });
    return ok(result);
  });
}
