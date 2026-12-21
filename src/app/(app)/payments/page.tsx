import { redirect } from "next/navigation";
import { PaymentsClient } from "@/components/feature/PaymentsClient";
import { getSession } from "@/server/auth";
import { getPaymentsPageData } from "@/server/services/payment-service";
import { getTreasuryByOwner } from "@/server/services/treasury-service";

export const dynamic = "force-dynamic";

export default async function PaymentsPage() {
  const session = await getSession();
  if (!session) redirect("/");
  const [initial, treasury] = await Promise.all([
    getPaymentsPageData(session.address),
    getTreasuryByOwner(session.address),
  ]);
  return (
    <PaymentsClient
      initial={initial}
      address={session.address}
      assetCode={treasury?.assetCode ?? null}
    />
  );
}
