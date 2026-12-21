import { redirect } from "next/navigation";
import { AgentsClient } from "@/components/feature/AgentsClient";
import { getSession } from "@/server/auth";
import { getPublicConfig } from "@/server/config";
import { getAgentsPageData } from "@/server/services/agent-service";
import { getTreasuryByOwner } from "@/server/services/treasury-service";

export const dynamic = "force-dynamic";

export default async function AgentsPage() {
  const session = await getSession();
  if (!session) redirect("/");
  const [initial, treasury] = await Promise.all([
    getAgentsPageData(session.address),
    getTreasuryByOwner(session.address),
  ]);
  const config = getPublicConfig();
  return (
    <AgentsClient
      initial={initial}
      address={session.address}
      hasTreasury={Boolean(treasury)}
      assetCode={treasury?.assetCode ?? null}
      appUrl={config.appUrl}
      explorerBase={config.explorerBase}
    />
  );
}
