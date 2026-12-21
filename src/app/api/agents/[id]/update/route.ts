import type { NextRequest } from "next/server";
import { requireSession } from "@/server/auth";
import { handle, ok, parseJson, requireSameOrigin } from "@/server/http";
import { updateAgent } from "@/server/services/agent-service";
import { updateAgentSchema } from "@/server/validation";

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
    const body = await parseJson(request, updateAgentSchema);
    const result = await updateAgent(session.address, id, body);
    return ok(result, result.action ? 201 : 200);
  });
}
