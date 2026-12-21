import { requireSession } from "@/server/auth";
import { prisma } from "@/server/db";
import { handle, ok } from "@/server/http";
import { getTreasuryByOwner, toTreasuryDTO } from "@/server/services/treasury-service";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET() {
  return handle(async () => {
    const session = await requireSession();
    const [user, treasury] = await Promise.all([
      prisma.user.findUnique({ where: { address: session.address } }),
      getTreasuryByOwner(session.address),
    ]);
    return ok({
      address: session.address,
      createdAt: user?.createdAt.toISOString() ?? null,
      treasury: treasury ? toTreasuryDTO(treasury) : null,
    });
  });
}
