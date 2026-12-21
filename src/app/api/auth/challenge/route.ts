import type { NextRequest } from "next/server";
import { createAuthChallenge } from "@/server/auth";
import { clientIp, handle, ok, parseJson, requireSameOrigin } from "@/server/http";
import { enforceRateLimit } from "@/server/rate-limit";
import { authChallengeSchema } from "@/server/validation";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(request: NextRequest) {
  return handle(async () => {
    requireSameOrigin(request);
    await enforceRateLimit(`auth-challenge:ip:${clientIp(request)}`, 30, 60_000);
    const body = await parseJson(request, authChallengeSchema);
    await enforceRateLimit(`auth-challenge:addr:${body.address.trim()}`, 10, 60_000);
    const challenge = await createAuthChallenge(body.address);
    return ok(challenge);
  });
}
