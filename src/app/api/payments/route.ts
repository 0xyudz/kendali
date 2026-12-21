import type { NextRequest } from "next/server";
import { requireSession } from "@/server/auth";
import { handle, ok, parseJson, requireSameOrigin } from "@/server/http";
import { createOwnerPayment, getPaymentsPageData } from "@/server/services/payment-service";
import { paymentCreateSchema } from "@/server/validation";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET() {
  return handle(async () => {
    const session = await requireSession();
    return ok(await getPaymentsPageData(session.address));
  });
}

export async function POST(request: NextRequest) {
  return handle(async () => {
    requireSameOrigin(request);
    const session = await requireSession();
    const body = await parseJson(request, paymentCreateSchema);
    const result = await createOwnerPayment(session.address, body);
    return ok(result, result.idempotent ? 200 : 201);
  });
}
