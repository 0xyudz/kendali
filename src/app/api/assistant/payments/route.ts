import type { NextRequest } from "next/server";
import { requireSession } from "@/server/auth";
import { handle, ok, parseJson, requireSameOrigin } from "@/server/http";
import { createAssistantPayment } from "@/server/services/payment-service";
import { paymentCreateSchema } from "@/server/validation";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * Creates a payment proposal from the AI Payment Assistant. This route is the
 * only way to record a proposal with source=AI, so the source can never be
 * spoofed by a client posting to the manual payments endpoint.
 */
export async function POST(request: NextRequest) {
  return handle(async () => {
    requireSameOrigin(request);
    const session = await requireSession();
    const body = await parseJson(request, paymentCreateSchema);
    const result = await createAssistantPayment(session.address, body);
    return ok(result, result.idempotent ? 200 : 201);
  });
}
