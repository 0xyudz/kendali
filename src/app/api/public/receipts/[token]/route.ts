import type { NextRequest } from "next/server";
import { clientIp, handle, notFound, ok } from "@/server/http";
import { enforceRateLimit } from "@/server/rate-limit";
import { getPublicReceipt } from "@/server/services/receipt-service";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(
  request: NextRequest,
  { params }: { params: Promise<{ token: string }> },
) {
  return handle(async () => {
    await enforceRateLimit(`public-receipt:ip:${clientIp(request)}`, 60, 60_000);
    const { token } = await params;
    const receipt = await getPublicReceipt(token);
    if (!receipt) {
      throw notFound(
        "RECEIPT_NOT_FOUND",
        "This shared receipt link is invalid or was revoked by its owner.",
      );
    }
    return ok({ receipt });
  });
}
