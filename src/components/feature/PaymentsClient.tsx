"use client";

import { RefreshCw } from "lucide-react";
import { useState } from "react";
import { ActionFeedback, useActionFlow } from "@/components/feature/ActionFlow";
import { NewPaymentCard } from "@/components/feature/payments/NewPaymentCard";
import { PaymentListCard } from "@/components/feature/payments/PaymentListCard";
import { RejectPaymentModal } from "@/components/feature/payments/RejectPaymentModal";
import { Alert } from "@/components/ui/Alert";
import { Button } from "@/components/ui/Button";
import { PageHeader } from "@/components/ui/Misc";
import { apiFetch, ApiError, errorMessage } from "@/lib/api";
import type {
  ActionResultDTO,
  PaymentDTO,
  PaymentsPageData,
  PreparedActionDTO,
} from "@/lib/dto";
import { formatAmount, shortenAddress } from "@/lib/format";

interface PaymentsClientProps {
  initial: PaymentsPageData;
  address: string;
  assetCode: string | null;
}

/**
 * Payment executions page shell: loads the proposals, owns the shared action
 * flow (wallet signature, submission, reconciliation) and the reject modal's
 * target. The form, the list and the modal live in `components/feature/payments/`.
 */
export function PaymentsClient({ initial, address, assetCode }: PaymentsClientProps) {
  const [data, setData] = useState<PaymentsPageData>(initial);
  const [refreshing, setRefreshing] = useState(false);
  const [refreshError, setRefreshError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [activePaymentId, setActivePaymentId] = useState<string | null>(null);
  const [rejectTarget, setRejectTarget] = useState<PaymentDTO | null>(null);
  const [rejecting, setRejecting] = useState(false);
  const flow = useActionFlow(address);

  const unit = assetCode ?? "USDC";

  async function refresh() {
    setRefreshing(true);
    setRefreshError(null);
    try {
      const fresh = await apiFetch<PaymentsPageData>("/api/payments");
      setData(fresh);
    } catch (error) {
      setRefreshError(errorMessage(error));
    } finally {
      setRefreshing(false);
    }
  }

  async function handleExecute(payment: PaymentDTO) {
    flow.clear();
    setNotice(null);
    setActivePaymentId(payment.id);
    try {
      // Resume an action that was already prepared or submitted instead of
      // preparing a second transaction for the same payment.
      if (payment.pendingAction) {
        const pending = payment.pendingAction;
        if (pending.status === "PREPARED") {
          if (pending.preparedBy === "AGENT") {
            flow.fail(
              "Your agent prepared this transaction and must submit it. Reject the payment if you want to cancel it.",
            );
            return;
          }
          const resumed: PreparedActionDTO = {
            actionId: pending.actionId,
            kind: "PAY",
            hash: pending.hash,
            xdr: pending.xdr,
            expiresAt: pending.expiresAt,
            networkPassphrase: pending.networkPassphrase,
          };
          const resumedResult = await flow.run(resumed);
          if (resumedResult?.status === "CONFIRMED") {
            flow.succeed(
              `Payment of ${formatAmount(payment.amountStroops)} ${payment.assetCode} to ${shortenAddress(payment.recipient)} confirmed on-chain.`,
            );
          }
          return;
        }
        // SUBMITTING / SUBMITTED: reconcile against the network.
        const reconciled = await apiFetch<ActionResultDTO>(`/api/actions/${pending.actionId}`);
        if (reconciled.status === "CONFIRMED") {
          flow.succeed(
            `Payment of ${formatAmount(payment.amountStroops)} ${payment.assetCode} to ${shortenAddress(payment.recipient)} confirmed on-chain.`,
          );
        } else if (reconciled.status === "FAILED" || reconciled.status === "EXPIRED") {
          flow.fail(reconciled.error ?? "The submitted transaction did not succeed.");
        } else {
          setNotice(
            "The submitted transaction is still waiting for ledger confirmation. Check again in a moment.",
          );
        }
        return;
      }

      const action = await apiFetch<PreparedActionDTO>(`/api/payments/${payment.id}/prepare`, {
        method: "POST",
      });
      const result = await flow.run(action);
      if (result?.status === "CONFIRMED") {
        flow.succeed(
          `Payment of ${formatAmount(payment.amountStroops)} ${payment.assetCode} to ${shortenAddress(payment.recipient)} confirmed on-chain.`,
        );
      }
    } catch (error) {
      if (error instanceof ApiError && error.code === "PAYMENT_EXECUTION_PENDING") {
        setNotice(
          "A transaction for this payment has already been submitted and is awaiting ledger confirmation. Refresh in a moment to see the final status.",
        );
      } else if (error instanceof ApiError && error.code === "PAYMENT_ACTION_SETTLED") {
        setNotice(error.message);
      } else {
        flow.fail(errorMessage(error));
      }
    } finally {
      setActivePaymentId(null);
      await refresh();
    }
  }

  async function handleReconcile(payment: PaymentDTO) {
    if (!payment.pendingAction) return;
    flow.clear();
    setNotice(null);
    setActivePaymentId(payment.id);
    try {
      const reconciled = await apiFetch<ActionResultDTO>(
        `/api/actions/${payment.pendingAction.actionId}`,
      );
      if (reconciled.status === "CONFIRMED") {
        setNotice(
          `Payment of ${formatAmount(payment.amountStroops)} ${payment.assetCode} confirmed on-chain.`,
        );
      } else if (reconciled.status === "FAILED" || reconciled.status === "EXPIRED") {
        setNotice(reconciled.error ?? "The submitted transaction did not succeed.");
      } else {
        setNotice("Still waiting for ledger confirmation. Check again in a moment.");
      }
    } catch (error) {
      setRefreshError(errorMessage(error));
    } finally {
      setActivePaymentId(null);
      await refresh();
    }
  }

  return (
    <div className="space-y-6">
      <PageHeader
        eyebrow="Payment Executions"
        title="Propose, approve, execute"
        description="Every payment is a proposal checked against your on-chain policy. You sign each execution with your wallet; nothing is sent until the treasury contract accepts it."
        actions={
          <Button variant="tertiary" size="sm" onClick={refresh} loading={refreshing}>
            {!refreshing ? <RefreshCw className="h-4 w-4" aria-hidden="true" /> : null}
            Refresh
          </Button>
        }
      />

      {refreshError ? (
        <Alert tone="error" title="Could not refresh payments">
          {refreshError}
        </Alert>
      ) : null}
      {data.chainError ? (
        <Alert tone="warning" title="On-chain policy state is unavailable">
          {data.chainError} New proposals cannot be evaluated until the network can be reached.
        </Alert>
      ) : null}
      <ActionFeedback progress={flow.progress} error={flow.error} />
      {notice ? (
        <Alert tone="success" title="Payment update">
          {notice}
        </Alert>
      ) : null}

      <NewPaymentCard
        policy={data.policy}
        unit={unit}
        hasTreasury={Boolean(assetCode)}
        onNotice={setNotice}
        onRefresh={refresh}
      />

      <PaymentListCard
        payments={data.payments}
        anyBusy={flow.busy || rejecting}
        activePaymentId={activePaymentId}
        flowBusy={flow.busy}
        onExecute={handleExecute}
        onReconcile={handleReconcile}
        onReject={setRejectTarget}
      />

      <RejectPaymentModal
        target={rejectTarget}
        onClose={() => setRejectTarget(null)}
        onBusyChange={setRejecting}
        onRejected={async (payment) => {
          setNotice(
            `Payment of ${formatAmount(payment.amountStroops)} ${payment.assetCode} to ${shortenAddress(payment.recipient)} was rejected.`,
          );
          setRejectTarget(null);
          await refresh();
        }}
      />
    </div>
  );
}
