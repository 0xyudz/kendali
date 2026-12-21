import type { NextRequest } from "next/server";
import { requireSession } from "@/server/auth";
import { handle, ok, parseJson, requireSameOrigin } from "@/server/http";
import { prepareCreateTreasury } from "@/server/services/treasury-service";
import { createTreasurySchema } from "@/server/validation";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(request: NextRequest) {
  return handle(async () => {
    requireSameOrigin(request);
    const session = await requireSession();
    const body = await parseJson(request, createTreasurySchema);
    const action = await prepareCreateTreasury(session.address, body);
    return ok(action, 201);
  });
}
