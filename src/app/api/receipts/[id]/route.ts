import type { NextRequest } from "next/server";
import { requireSession } from "@/server/auth";
import { handle, notFound, ok } from "@/server/http";
import { getReceiptPageData } from "@/server/services/receipt-service";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(
  _request: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  return handle(async () => {
    const session = await requireSession();
    const { id } = await params;
    const receipt = await getReceiptPageData(session.address, id);
    if (!receipt) {
      throw notFound("RECEIPT_NOT_FOUND", "This receipt was not found.");
    }
    return ok({ receipt });
  });
}
