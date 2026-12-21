import type { NextRequest } from "next/server";
import { requireSession } from "@/server/auth";
import { handle, ok, parseJson, requireSameOrigin } from "@/server/http";
import { prepareUpdatePolicy } from "@/server/services/policy-service";
import { policyInputSchema } from "@/server/validation";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(request: NextRequest) {
  return handle(async () => {
    requireSameOrigin(request);
    const session = await requireSession();
    const body = await parseJson(request, policyInputSchema);
    const action = await prepareUpdatePolicy(session.address, body);
    return ok(action, 201);
  });
}
