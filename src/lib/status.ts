import type { BadgeTone } from "@/components/ui/Badge";

export function paymentStatusTone(status: string): BadgeTone {
  switch (status) {
    case "CONFIRMED":
      return "positive";
    case "PENDING_APPROVAL":
      return "warning";
    case "APPROVED":
      return "lime";
    case "FAILED":
    case "REJECTED":
      return "negative";
    case "SUBMITTED":
      return "dark";
    default:
      return "neutral";
  }
}

export function agentStatusTone(status: string): BadgeTone {
  switch (status) {
    case "ACTIVE":
      return "positive";
    case "PENDING":
      return "warning";
    case "PAUSED":
      return "neutral";
    case "REVOKED":
      return "negative";
    default:
      return "neutral";
  }
}

export function receiptKindLabel(kind: string): string {
  switch (kind) {
    case "PAYMENT":
      return "Payment";
    case "DEPOSIT":
      return "Deposit";
    case "WITHDRAWAL":
      return "Withdrawal";
    case "ALLOCATION":
      return "Allocation";
    default:
      return "Receipt";
  }
}

export function runStatusTone(status: string): BadgeTone {
  switch (status) {
    case "CONFIRMED":
      return "positive";
    case "PENDING":
    case "SUBMITTED":
      return "warning";
    case "FAILED":
      return "negative";
    default:
      return "neutral";
  }
}
