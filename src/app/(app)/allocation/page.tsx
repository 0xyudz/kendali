import { redirect } from "next/navigation";
import { AllocationClient } from "@/components/feature/AllocationClient";
import { getSession } from "@/server/auth";
import { getAllocationPageData } from "@/server/services/allocation-service";
import { getTreasuryByOwner } from "@/server/services/treasury-service";

export const dynamic = "force-dynamic";

export default async function AllocationPage() {
  const session = await getSession();
  if (!session) redirect("/");
  const [initial, treasury] = await Promise.all([
    getAllocationPageData(session.address),
    getTreasuryByOwner(session.address),
  ]);
  return (
    <AllocationClient
      initial={initial}
      address={session.address}
      assetCode={treasury?.assetCode ?? null}
    />
  );
}
