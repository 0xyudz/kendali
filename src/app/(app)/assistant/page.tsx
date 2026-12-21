import { redirect } from "next/navigation";
import { AssistantClient } from "@/components/feature/AssistantClient";
import { getSession } from "@/server/auth";
import { getPublicConfig } from "@/server/config";
import { getTreasuryByOwner } from "@/server/services/treasury-service";

export const dynamic = "force-dynamic";

export default async function AssistantPage() {
  const session = await getSession();
  if (!session) redirect("/");
  const [config, treasury] = await Promise.all([
    Promise.resolve(getPublicConfig()),
    getTreasuryByOwner(session.address),
  ]);
  return <AssistantClient config={config} treasuryAssetCode={treasury?.assetCode ?? null} />;
}
