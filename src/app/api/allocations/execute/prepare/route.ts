import type { NextRequest } from "next/server";
import { requireSession } from "@/server/auth";
import { handle, ok, parseJson, requireSameOrigin } from "@/server/http";
import { prepareAllocationExecution } from "@/server/services/allocation-service";
import { allocationAmountSchema } from "@/server/validation";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(request: NextRequest) {
  return handle(async () => {
    requireSameOrigin(request);
    const session = await requireSession();
    const body = await parseJson(request, allocationAmountSchema);
    const result = await prepareAllocationExecution(session.address, body.amount);
    return ok(result, 201);
  });
}
