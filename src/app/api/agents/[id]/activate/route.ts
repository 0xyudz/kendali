import type { NextRequest } from "next/server";
import { requireSession } from "@/server/auth";
import { handle, ok, requireSameOrigin } from "@/server/http";
import { prepareAgentStateChange } from "@/server/services/agent-service";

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
    const result = await prepareAgentStateChange(session.address, id, "ACTIVATE");
    return ok(result, 201);
  });
}
