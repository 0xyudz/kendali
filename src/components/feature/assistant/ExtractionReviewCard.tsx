"use client";

import { FileText } from "lucide-react";
import { Alert } from "@/components/ui/Alert";
import { Badge } from "@/components/ui/Badge";
import { Card, CardHeader } from "@/components/ui/Card";
import type { AiExtractionResponseDTO } from "@/lib/dto";

interface ExtractionReviewCardProps {
  result: AiExtractionResponseDTO;
}

/**
 * Step 2: show every extracted field verbatim so the owner can compare it with
 * the original invoice. Nothing here is editable or actionable — the editable
 * copy lives in the proposal card.
 */
export function ExtractionReviewCard({ result }: ExtractionReviewCardProps) {
  const extraction = result.extraction;

  return (
    <Card padding="lg">
      <CardHeader
        icon={<FileText className="h-5 w-5" />}
        title="2 · Review the extracted data"
        description="AI output is untrusted. Check every value against the original invoice before creating a proposal."
        action={
          <div className="flex flex-wrap gap-2">
            <Badge tone="outline">{result.model}</Badge>
            <Badge tone={extraction.confidence >= 0.8 ? "positive" : "warning"}>
              {Math.round(extraction.confidence * 100)}% confidence
            </Badge>
          </div>
        }
      />
      {extraction.uncertain_fields.length > 0 ? (
        <Alert tone="warning" title="Some fields are uncertain" className="mt-6">
          <p>
            The model flagged these fields as missing, partial, or ambiguous:{" "}
            <span className="font-mono text-xs">{extraction.uncertain_fields.join(", ")}</span>. Verify them against
            the original invoice before creating a proposal.
          </p>
        </Alert>
      ) : null}
      <dl className="mt-6 grid gap-x-6 gap-y-4 text-sm sm:grid-cols-2 lg:grid-cols-3">
        {[
          ["Recipient / vendor", extraction.vendor_name],
          ["Invoice number", extraction.invoice_number],
          ["Invoice date", extraction.invoice_date],
          ["Due date", extraction.due_date],
          ["Currency", extraction.currency],
          ["Subtotal", extraction.subtotal],
          ["Tax", extraction.tax],
          ["Total", extraction.total],
          ["Payment terms", extraction.payment_terms],
          ["Payment description", extraction.payment_description],
          ["Recipient address on invoice", extraction.recipient_address],
        ].map(([label, value]) => (
          <div key={label} className="min-w-0">
            <dt className="text-xs font-semibold uppercase tracking-[0.1em] text-body">{label}</dt>
            <dd className={`mt-1 break-words font-medium ${value === null ? "text-body" : "text-ink"}`}>
              {value ?? "Not found on invoice"}
            </dd>
          </div>
        ))}
        {extraction.notes ? (
          <div className="min-w-0 sm:col-span-2 lg:col-span-3">
            <dt className="text-xs font-semibold uppercase tracking-[0.1em] text-body">Notes</dt>
            <dd className="mt-1 break-words font-medium text-ink">{extraction.notes}</dd>
          </div>
        ) : null}
      </dl>

      {extraction.line_items.length > 0 ? (
        <div className="mt-6 overflow-x-auto">
          <table className="w-full min-w-[520px] text-left text-sm">
            <thead>
              <tr className="border-b border-ink/10 text-xs font-semibold uppercase tracking-[0.1em] text-body">
                <th className="pb-2 pr-4">Line item</th>
                <th className="pb-2 pr-4">Qty</th>
                <th className="pb-2 pr-4">Unit price</th>
                <th className="pb-2">Amount</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-ink/10">
              {extraction.line_items.map((item, index) => (
                <tr key={`${item.description}-${index}`}>
                  <td className="py-2 pr-4 text-ink">{item.description}</td>
                  <td className="py-2 pr-4 text-body">{item.quantity ?? "—"}</td>
                  <td className="py-2 pr-4 text-body">{item.unit_price ?? "—"}</td>
                  <td className="py-2 text-body">{item.amount ?? "—"}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : null}
    </Card>
  );
}
