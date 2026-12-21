import { redirect } from "next/navigation";
import { PoliciesClient } from "@/components/feature/PoliciesClient";
import { getSession } from "@/server/auth";
import { getPoliciesPageData } from "@/server/services/policy-service";
import { getTreasuryByOwner } from "@/server/services/treasury-service";

export const dynamic = "force-dynamic";

export default async function PoliciesPage() {
  const session = await getSession();
  if (!session) redirect("/");
  const [initial, treasury] = await Promise.all([
    getPoliciesPageData(session.address),
    getTreasuryByOwner(session.address),
  ]);
  return (
    <PoliciesClient
      initial={initial}
      address={session.address}
      assetCode={treasury?.assetCode ?? "USDC"}
    />
  );
}
