import type { NextRequest } from "next/server";
import { requireSession } from "@/server/auth";
import { handle, ok, requireSameOrigin } from "@/server/http";
import { prepareOwnerPaymentExecution } from "@/server/services/payment-service";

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
    const action = await prepareOwnerPaymentExecution(session.address, id);
    return ok(action, 201);
  });
}
