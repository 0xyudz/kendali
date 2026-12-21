import type { NextRequest } from "next/server";
import { requireSession } from "@/server/auth";
import { handle, ok, requireSameOrigin } from "@/server/http";
import { shareReceipt, unshareReceipt } from "@/server/services/receipt-service";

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
    const share = await shareReceipt(session.address, id);
    return ok(share);
  });
}

export async function DELETE(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  return handle(async () => {
    requireSameOrigin(request);
    const session = await requireSession();
    const { id } = await params;
    await unshareReceipt(session.address, id);
    return ok({ revoked: true });
  });
}
