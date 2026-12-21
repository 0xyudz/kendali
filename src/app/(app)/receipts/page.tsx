import { ReceiptText } from "lucide-react";
import Link from "next/link";
import { redirect } from "next/navigation";
import { Badge } from "@/components/ui/Badge";
import { buttonClasses } from "@/components/ui/Button";
import { Card } from "@/components/ui/Card";
import { EmptyState } from "@/components/ui/EmptyState";
import { ExplorerLink, PageHeader } from "@/components/ui/Misc";
import { getSession } from "@/server/auth";
import { getReceiptsPageData } from "@/server/services/receipt-service";
import { formatAmount, formatDateTime, shortenAddress, shortenHash } from "@/lib/format";
import { receiptKindLabel } from "@/lib/status";

export const dynamic = "force-dynamic";

function isAddressLike(value: string): boolean {
  return /^[GC][A-Z2-7]{55}$/.test(value) || /^[GC][A-Z0-9]{20,}$/i.test(value);
}

export default async function ReceiptsPage() {
  const session = await getSession();
  if (!session) redirect("/");
  const { receipts } = await getReceiptsPageData(session.address);

  return (
    <div className="space-y-6">
      <PageHeader
        eyebrow="Receipts"
        title="Verifiable receipts"
        description="Every confirmed payment, deposit, withdrawal and allocation produces a receipt tied to its Stellar transaction. Re-verify any receipt against the network or share a read-only public link."
        actions={
          <Link href="/payments" className={buttonClasses("primary", "sm")}>
            New payment
          </Link>
        }
      />

      <Card padding="lg">
        {receipts.length === 0 ? (
          <EmptyState
            icon={ReceiptText}
            title="No receipts yet"
            description="Once a deposit, withdrawal, payment or allocation is confirmed on Stellar, its receipt appears here automatically."
            action={
              <Link href="/treasury" className={buttonClasses("secondary", "md")}>
                Go to Treasury
              </Link>
            }
          />
        ) : (
          <ul className="divide-y divide-ink/10">
            {receipts.map((receipt) => (
              <li
                key={receipt.id}
                className="flex flex-col gap-3 py-4 first:pt-0 last:pb-0 lg:flex-row lg:items-center lg:justify-between"
              >
                <div className="min-w-0">
                  <div className="flex flex-wrap items-center gap-2">
                    <p className="font-display text-xl font-semibold leading-7 tracking-[-0.01em] text-ink">
                      {formatAmount(receipt.amountStroops)} {receipt.assetCode}
                    </p>
                    <Badge tone="outline">{receiptKindLabel(receipt.kind)}</Badge>
                    <Badge tone={receipt.status === "CONFIRMED" ? "positive" : "neutral"} className="px-2.5 py-0.5 text-xs">
                      {receipt.status === "CONFIRMED" ? "Confirmed" : receipt.status}
                    </Badge>
                    {receipt.verifiedAt ? (
                      <Badge tone="positive" className="px-2.5 py-0.5 text-xs">
                        Verified
                      </Badge>
                    ) : (
                      <Badge tone="neutral" className="px-2.5 py-0.5 text-xs">
                        Not yet verified
                      </Badge>
                    )}
                  </div>
                  <p className="mt-1 break-words text-sm leading-5 text-body">
                    {isAddressLike(receipt.sender) ? shortenAddress(receipt.sender, 6, 6) : receipt.sender}
                    {" → "}
                    {isAddressLike(receipt.recipient) ? shortenAddress(receipt.recipient, 6, 6) : receipt.recipient}
                    {receipt.memo ? ` · ${receipt.memo}` : ""}
                  </p>
                  <p className="mt-0.5 text-sm leading-5 text-body">{formatDateTime(receipt.createdAt)}</p>
                </div>
                <div className="flex shrink-0 flex-wrap items-center gap-4">
                  <ExplorerLink href={receipt.explorerUrl}>{shortenHash(receipt.txHash)}</ExplorerLink>
                  <Link
                    href={`/receipts/${receipt.id}`}
                    className={buttonClasses("tertiary", "sm")}
                  >
                    Open receipt
                  </Link>
                </div>
              </li>
            ))}
          </ul>
        )}
      </Card>
    </div>
  );
}
