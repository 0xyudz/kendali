import type { NextRequest } from "next/server";
import { handle, ok, parseJson } from "@/server/http";
import { authenticateAgentRequest } from "@/server/services/agent-service";
import { createAgentProposal, getAgentPayments } from "@/server/services/payment-service";
import { agentPaymentCreateSchema } from "@/server/validation";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(request: NextRequest) {
  return handle(async () => {
    const { agent, treasury } = await authenticateAgentRequest(request);
    const payments = await getAgentPayments(agent.id, treasury.id);
    return ok({ payments });
  });
}

export async function POST(request: NextRequest) {
  return handle(async () => {
    const { agent, treasury } = await authenticateAgentRequest(request);
    const body = await parseJson(request, agentPaymentCreateSchema);
    const result = await createAgentProposal(agent, treasury, body);
    return ok(result, result.idempotent ? 200 : 201);
  });
}
