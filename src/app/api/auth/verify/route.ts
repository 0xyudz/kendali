import type { NextRequest } from "next/server";
import {
  SESSION_COOKIE,
  sessionCookieOptions,
  verifyAuthChallenge,
} from "@/server/auth";
import { clientIp, handle, ok, parseJson, requireSameOrigin } from "@/server/http";
import { enforceRateLimit } from "@/server/rate-limit";
import { authVerifySchema } from "@/server/validation";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(request: NextRequest) {
  return handle(async () => {
    requireSameOrigin(request);
    await enforceRateLimit(`auth-verify:ip:${clientIp(request)}`, 30, 60_000);
    const body = await parseJson(request, authVerifySchema);
    const result = await verifyAuthChallenge(body.challengeId, body.signedXdr);
    const response = ok({ address: result.address });
    response.cookies.set(SESSION_COOKIE, result.token, sessionCookieOptions());
    return response;
  });
}
