import { requireSession } from "@/server/auth";
import { handle, ok } from "@/server/http";
import { getPoliciesPageData } from "@/server/services/policy-service";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET() {
  return handle(async () => {
    const session = await requireSession();
    return ok(await getPoliciesPageData(session.address));
  });
}
