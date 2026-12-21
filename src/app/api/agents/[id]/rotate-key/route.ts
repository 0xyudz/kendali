import type { NextRequest } from "next/server";
import { requireSession } from "@/server/auth";
import { handle, ok, requireSameOrigin } from "@/server/http";
import { rotateAgentKey } from "@/server/services/agent-service";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * Issues a new API key for an agent. The previous key is invalidated at once;
 * the new key is shown to the owner once and stored only as a hash.
 */
export async function POST(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  return handle(async () => {
    requireSameOrigin(request);
    const session = await requireSession();
    const { id } = await params;
    const result = await rotateAgentKey(session.address, id);
    return ok(result);
  });
}
