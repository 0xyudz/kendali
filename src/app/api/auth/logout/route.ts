import type { NextRequest } from "next/server";
import { getSession, revokeSessions, SESSION_COOKIE, sessionCookieOptions } from "@/server/auth";
import { handle, ok, requireSameOrigin } from "@/server/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(request: NextRequest) {
  return handle(async () => {
    requireSameOrigin(request);
    const session = await getSession();
    if (session) {
      await revokeSessions(session.address);
    }
    const response = ok({ signedOut: true });
    response.cookies.set(SESSION_COOKIE, "", { ...sessionCookieOptions(), maxAge: 0 });
    return response;
  });
}
