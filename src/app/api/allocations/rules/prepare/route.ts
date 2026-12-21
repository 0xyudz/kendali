import type { NextRequest } from "next/server";
import { requireSession } from "@/server/auth";
import { handle, ok, parseJson, requireSameOrigin } from "@/server/http";
import { prepareSetAllocationRules } from "@/server/services/allocation-service";
import { allocationRulesSchema } from "@/server/validation";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(request: NextRequest) {
  return handle(async () => {
    requireSameOrigin(request);
    const session = await requireSession();
    const body = await parseJson(request, allocationRulesSchema);
    const action = await prepareSetAllocationRules(session.address, body.rules);
    return ok(action, 201);
  });
}
