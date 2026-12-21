import type { NextRequest } from "next/server";
import { requireSession } from "@/server/auth";
import { handle, ok } from "@/server/http";
import { getActionForOwner, reconcileAndDescribe } from "@/server/services/action-service";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(
  _request: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  return handle(async () => {
    const session = await requireSession();
    const { id } = await params;
    const action = await getActionForOwner(id, session.address);
    const result = await reconcileAndDescribe(action);
    return ok(result);
  });
}
