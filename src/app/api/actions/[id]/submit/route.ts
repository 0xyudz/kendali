import type { NextRequest } from "next/server";
import { requireSession } from "@/server/auth";
import { forbidden, handle, ok, parseJson, requireSameOrigin } from "@/server/http";
import { getActionForOwner, submitAction } from "@/server/services/action-service";
import { submitActionSchema } from "@/server/validation";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  return handle(async () => {
    requireSameOrigin(request);
    const session = await requireSession();
    const { id } = await params;
    const body = await parseJson(request, submitActionSchema);
    const action = await getActionForOwner(id, session.address);
    if (action.agentId) {
      throw forbidden(
        "AGENT_ACTION",
        "Agent-prepared actions can only be submitted through the agent API by the agent that prepared them.",
      );
    }
    const result = await submitAction(action, body.signedXdr, {
      expectedSigner: session.address,
    });
    return ok(result);
  });
}
