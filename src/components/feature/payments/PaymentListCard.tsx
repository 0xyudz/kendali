"use client";

import { CheckCircle2, Send } from "lucide-react";
import Link from "next/link";
import { useState } from "react";
import { PaymentProposalCard } from "@/components/feature/payments/PaymentProposalCard";
import { buttonClasses } from "@/components/ui/Button";
import { Card, CardHeader } from "@/components/ui/Card";
import { EmptyState } from "@/components/ui/EmptyState";
import type { PaymentDTO } from "@/lib/dto";

type PaymentFilter = "ALL" | "PENDING_APPROVAL" | "APPROVED" | "SUBMITTED" | "HISTORY";

const FILTERS: Array<{ key: PaymentFilter; label: string }> = [
  { key: "ALL", label: "All" },
  { key: "PENDING_APPROVAL", label: "Needs approval" },
  { key: "APPROVED", label: "Ready to pay" },
  { key: "SUBMITTED", label: "Submitted" },
  { key: "HISTORY", label: "History" },
];

function matchesFilter(payment: PaymentDTO, filter: PaymentFilter): boolean {
  if (filter === "ALL") return true;
  if (filter === "PENDING_APPROVAL") return payment.status === "PENDING_APPROVAL";
  if (filter === "APPROVED") return payment.status === "APPROVED";
  if (filter === "SUBMITTED") return payment.status === "SUBMITTED";
  return !["PENDING_APPROVAL", "APPROVED", "SUBMITTED"].includes(payment.status);
}

interface PaymentListCardProps {
  payments: PaymentDTO[];
  /** True while any wallet flow or rejection on the page is running. */
  anyBusy: boolean;
  /** Id of the payment whose wallet flow is running, if any. */
  activePaymentId: string | null;
  /** True while the shared action flow is busy, for per-row spinners. */
  flowBusy: boolean;
  onExecute: (payment: PaymentDTO) => void;
  onReconcile: (payment: PaymentDTO) => void;
  onReject: (payment: PaymentDTO) => void;
}

/**
 * The proposal list with its lifecycle filters. Filtering is pure view state, so
 * it lives here; executing, reconciling and rejecting are delegated to the page
 * that owns the wallet flow.
 */
export function PaymentListCard({
  payments,
  anyBusy,
  activePaymentId,
  flowBusy,
  onExecute,
  onReconcile,
  onReject,
}: PaymentListCardProps) {
  const [filter, setFilter] = useState<PaymentFilter>("ALL");

  const visiblePayments = payments.filter((payment) => matchesFilter(payment, filter));
  const counts: Record<PaymentFilter, number> = {
    ALL: payments.length,
    PENDING_APPROVAL: payments.filter((p) => matchesFilter(p, "PENDING_APPROVAL")).length,
    APPROVED: payments.filter((p) => matchesFilter(p, "APPROVED")).length,
    SUBMITTED: payments.filter((p) => matchesFilter(p, "SUBMITTED")).length,
    HISTORY: payments.filter((p) => matchesFilter(p, "HISTORY")).length,
  };

  return (
    <Card padding="lg">
      <CardHeader
        icon={<CheckCircle2 className="h-5 w-5" />}
        title="Payment proposals"
        description="Approve and sign pending proposals, reject ones you do not want to pay, and track confirmed executions."
      />

      <div className="mt-5 flex flex-wrap gap-2" role="tablist" aria-label="Filter payments">
        {FILTERS.map((item) => (
          <button
            key={item.key}
            type="button"
            role="tab"
            aria-selected={filter === item.key}
            onClick={() => setFilter(item.key)}
            className={`rounded-pill px-3.5 py-1.5 text-sm font-semibold transition-colors ${
              filter === item.key
                ? "bg-ink text-primary"
                : "bg-canvas-soft text-body hover:bg-primary-pale hover:text-ink"
            }`}
          >
            {item.label} ({counts[item.key]})
          </button>
        ))}
      </div>

      {payments.length === 0 ? (
        <EmptyState
          className="mt-6"
          icon={Send}
          title="No payment proposals yet"
          description="Create a payment proposal above, or use the AI Payment Assistant to turn an invoice into a proposal that you review and approve."
          action={
            <Link href="/assistant" className={buttonClasses("primary", "sm")}>
              Open AI Payment Assistant
            </Link>
          }
        />
      ) : visiblePayments.length === 0 ? (
        <p className="mt-6 text-sm leading-5 text-body">No proposals match this filter.</p>
      ) : (
        <ul className="mt-5 space-y-4">
          {visiblePayments.map((payment) => (
            <PaymentProposalCard
              key={payment.id}
              payment={payment}
              busy={flowBusy && activePaymentId === payment.id}
              anyBusy={anyBusy}
              onExecute={onExecute}
              onReconcile={onReconcile}
              onReject={onReject}
            />
          ))}
        </ul>
      )}
    </Card>
  );
}
