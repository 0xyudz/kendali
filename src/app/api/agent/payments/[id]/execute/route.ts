import type { NextRequest } from "next/server";
import { handle, ok } from "@/server/http";
import { authenticateAgentRequest } from "@/server/services/agent-service";
import { prepareAgentPaymentExecution } from "@/server/services/payment-service";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  return handle(async () => {
    const { agent, treasury } = await authenticateAgentRequest(request);
    const { id } = await params;
    const action = await prepareAgentPaymentExecution(agent, treasury, id);
    return ok(action, 201);
  });
}
