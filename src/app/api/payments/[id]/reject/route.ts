import type { NextRequest } from "next/server";
import { requireSession } from "@/server/auth";
import { handle, ok, parseJson, requireSameOrigin } from "@/server/http";
import { rejectPayment } from "@/server/services/payment-service";
import { paymentRejectSchema } from "@/server/validation";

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
    const body = await parseJson(request, paymentRejectSchema);
    const payment = await rejectPayment(session.address, id, body.reason);
    return ok({ payment });
  });
}
