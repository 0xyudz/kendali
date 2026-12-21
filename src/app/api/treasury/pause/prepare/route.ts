import type { NextRequest } from "next/server";
import { requireSession } from "@/server/auth";
import { handle, ok, parseJson, requireSameOrigin } from "@/server/http";
import { prepareSetPaused } from "@/server/services/treasury-service";
import { setPausedSchema } from "@/server/validation";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(request: NextRequest) {
  return handle(async () => {
    requireSameOrigin(request);
    const session = await requireSession();
    const body = await parseJson(request, setPausedSchema);
    const action = await prepareSetPaused(session.address, body.paused);
    return ok(action, 201);
  });
}
