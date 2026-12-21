import type { NextRequest } from "next/server";
import { requireSession } from "@/server/auth";
import { handle, ok } from "@/server/http";
import { getOwnerPaymentDTO } from "@/server/services/payment-service";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(
  _request: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  return handle(async () => {
    const session = await requireSession();
    const { id } = await params;
    const payment = await getOwnerPaymentDTO(session.address, id);
    return ok({ payment });
  });
}
