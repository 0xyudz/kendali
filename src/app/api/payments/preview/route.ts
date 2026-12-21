import type { NextRequest } from "next/server";
import { requireSession } from "@/server/auth";
import { handle, ok, parseJson, requireSameOrigin } from "@/server/http";
import { previewPayment } from "@/server/services/payment-service";
import { paymentPreviewSchema } from "@/server/validation";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(request: NextRequest) {
  return handle(async () => {
    requireSameOrigin(request);
    const session = await requireSession();
    const body = await parseJson(request, paymentPreviewSchema);
    const result = await previewPayment(session.address, body.recipient, body.amount);
    return ok(result);
  });
}
