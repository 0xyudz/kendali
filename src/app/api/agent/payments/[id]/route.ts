import type { NextRequest } from "next/server";
import { handle, ok } from "@/server/http";
import { authenticateAgentRequest } from "@/server/services/agent-service";
import { getAgentPayment } from "@/server/services/payment-service";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  return handle(async () => {
    const { agent, treasury } = await authenticateAgentRequest(request);
    const { id } = await params;
    const payment = await getAgentPayment(agent.id, treasury.id, id);
    return ok({ payment });
  });
}
