import { requireSession } from "@/server/auth";
import { handle, ok } from "@/server/http";
import { getTreasuryPageData } from "@/server/services/treasury-service";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET() {
  return handle(async () => {
    const session = await requireSession();
    const data = await getTreasuryPageData(session.address);
    return ok(data);
  });
}
