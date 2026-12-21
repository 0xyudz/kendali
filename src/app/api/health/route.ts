import { NextResponse } from "next/server";
import { getConfig } from "@/server/config";
import { ensureSqliteJournalMode, prisma } from "@/server/db";
import { handle } from "@/server/http";
import { getRpcServer } from "@/server/stellar/client";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * Liveness/readiness probe. Raw driver and RPC error messages can contain file
 * paths, hostnames or credentials, so they are logged server-side and replaced
 * with stable codes in the response.
 */
export async function GET() {
  return handle(async () => {
    const config = getConfig();

    let databaseOk = false;
    let databaseError: string | null = null;
    try {
      await ensureSqliteJournalMode();
      await prisma.$queryRaw`SELECT 1`;
      databaseOk = true;
    } catch (error) {
      console.error(
        "[kendali] health: database check failed:",
        error instanceof Error ? error.message : "unknown error",
      );
      databaseError = "DATABASE_UNAVAILABLE";
    }

    let rpcOk = false;
    let rpcError: string | null = null;
    let latestLedger: number | null = null;
    try {
      const health = await getRpcServer().getHealth();
      rpcOk = health.status === "healthy";
      latestLedger = health.latestLedger ?? null;
      if (!rpcOk) rpcError = "RPC_UNHEALTHY";
    } catch (error) {
      console.error(
        "[kendali] health: RPC check failed:",
        error instanceof Error ? error.message : "unknown error",
      );
      rpcError = "RPC_UNAVAILABLE";
    }

    const healthy = databaseOk && rpcOk;
    return NextResponse.json(
      {
        status: healthy ? "ok" : "degraded",
        network: config.stellar.network,
        database: { ok: databaseOk, error: databaseError },
        rpc: { ok: rpcOk, error: rpcError, latestLedger },
        factoryContractId: config.stellar.factoryContractId,
        aiConfigured: Boolean(config.openrouter.apiKey),
      },
      { status: healthy ? 200 : 503, headers: { "Cache-Control": "no-store" } },
    );
  });
}
