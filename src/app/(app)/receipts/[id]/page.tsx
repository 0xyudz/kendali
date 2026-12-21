import { notFound, redirect } from "next/navigation";
import { ReceiptDetailClient } from "@/components/feature/ReceiptDetailClient";
import { getSession } from "@/server/auth";
import { getReceiptPageData } from "@/server/services/receipt-service";

export const dynamic = "force-dynamic";

export default async function ReceiptDetailPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const session = await getSession();
  if (!session) redirect("/");
  const { id } = await params;
  const receipt = await getReceiptPageData(session.address, id);
  if (!receipt) notFound();
  return <ReceiptDetailClient initialReceipt={receipt} />;
}
