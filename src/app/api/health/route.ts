import { NextResponse } from "next/server";
import { getConfig } from "@/server/config";
import { prisma } from "@/server/db";
import { handle } from "@/server/http";
import { getRpcServer } from "@/server/stellar/client";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET() {
  return handle(async () => {
    const config = getConfig();
    let databaseOk = false;
    let databaseError: string | null = null;
    try {
      await prisma.$queryRaw`SELECT 1`;
      databaseOk = true;
    } catch (error) {
      databaseError = error instanceof Error ? error.message : "Database unavailable";
    }

    let rpcOk = false;
    let rpcError: string | null = null;
    let latestLedger: number | null = null;
    try {
      const health = await getRpcServer().getHealth();
      rpcOk = health.status === "healthy";
      latestLedger = health.latestLedger ?? null;
      if (!rpcOk) rpcError = `RPC status: ${health.status}`;
    } catch (error) {
      rpcError = error instanceof Error ? error.message : "RPC unavailable";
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
