import type { NextRequest } from "next/server";
import { requireSession } from "@/server/auth";
import { handle, ok, requireSameOrigin } from "@/server/http";
import { prepareRenewTreasuryState } from "@/server/services/treasury-service";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * Prepares the keeper transaction that renews the treasury contract's on-chain
 * state TTL (or restores it when the network already archived the entry).
 * The call moves no funds and changes no policy; the owner only signs to pay
 * the network fee.
 */
export async function POST(request: NextRequest) {
  return handle(async () => {
    requireSameOrigin(request);
    const session = await requireSession();
    const action = await prepareRenewTreasuryState(session.address);
    return ok(action, 201);
  });
}
