import { redirect } from "next/navigation";
import { TreasuryClient } from "@/components/feature/TreasuryClient";
import { getSession } from "@/server/auth";
import { getPublicConfig } from "@/server/config";
import { getTreasuryPageData } from "@/server/services/treasury-service";

export const dynamic = "force-dynamic";

export default async function TreasuryPage() {
  const session = await getSession();
  if (!session) redirect("/");
  const [initial, config] = await Promise.all([
    getTreasuryPageData(session.address),
    Promise.resolve(getPublicConfig()),
  ]);
  return <TreasuryClient initial={initial} config={config} address={session.address} />;
}
