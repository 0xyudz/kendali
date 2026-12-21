import type { NextRequest } from "next/server";
import { requireSession } from "@/server/auth";
import { handle, ok, parseJson, requireSameOrigin } from "@/server/http";
import { prepareWithdraw } from "@/server/services/treasury-service";
import { withdrawSchema } from "@/server/validation";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(request: NextRequest) {
  return handle(async () => {
    requireSameOrigin(request);
    const session = await requireSession();
    const body = await parseJson(request, withdrawSchema);
    const action = await prepareWithdraw(session.address, body.to, body.amount);
    return ok(action, 201);
  });
}
