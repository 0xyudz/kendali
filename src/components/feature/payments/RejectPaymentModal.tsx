"use client";

import { useState } from "react";
import { Alert } from "@/components/ui/Alert";
import { Button } from "@/components/ui/Button";
import { Field, Input } from "@/components/ui/Field";
import { Modal } from "@/components/ui/Modal";
import { apiFetch, errorMessage } from "@/lib/api";
import type { PaymentDTO } from "@/lib/dto";
import { formatAmount, shortenAddress } from "@/lib/format";

interface RejectPaymentModalProps {
  /** The proposal being rejected; the modal is open whenever this is non-null. */
  target: PaymentDTO | null;
  /** Closes the modal without rejecting; ignored while a request is in flight. */
  onClose: () => void;
  /** Reported so the page can disable other wallet actions during the request. */
  onBusyChange: (busy: boolean) => void;
  /** Called with the rejected payment so the page can report and refresh. */
  onRejected: (payment: PaymentDTO) => Promise<void>;
}

/**
 * Rejecting cancels any prepared transaction for the proposal, so the reason is
 * captured here and sent with the request. Nothing is rejected without an
 * explicit click on the danger button.
 */
export function RejectPaymentModal({ target, onClose, onBusyChange, onRejected }: RejectPaymentModalProps) {
  const [reason, setReason] = useState("");
  const [rejecting, setRejecting] = useState(false);
  const [rejectError, setRejectError] = useState<string | null>(null);

  function close() {
    if (rejecting) return;
    setReason("");
    setRejectError(null);
    onClose();
  }

  async function handleReject() {
    if (!target) return;
    setRejecting(true);
    onBusyChange(true);
    setRejectError(null);
    try {
      const response = await apiFetch<{ payment: PaymentDTO }>(`/api/payments/${target.id}/reject`, {
        method: "POST",
        body: { reason: reason.trim() || null },
      });
      setReason("");
      await onRejected(response.payment);
    } catch (error) {
      setRejectError(errorMessage(error));
    } finally {
      setRejecting(false);
      onBusyChange(false);
    }
  }

  return (
    <Modal
      open={target !== null}
      onClose={close}
      title="Reject payment proposal"
      description={
        target
          ? `Reject ${formatAmount(target.amountStroops)} ${target.assetCode} to ${shortenAddress(target.recipient)}? Any prepared transaction for this proposal is cancelled.`
          : undefined
      }
      footer={
        <>
          <Button variant="tertiary" onClick={close} disabled={rejecting}>
            Keep proposal
          </Button>
          <Button variant="danger" onClick={handleReject} loading={rejecting}>
            Reject payment
          </Button>
        </>
      }
    >
      <div className="space-y-4">
        <Field label="Reason" htmlFor="reject-reason" optional hint="Stored on the proposal for your records.">
          <Input
            id="reject-reason"
            placeholder="Duplicate invoice"
            value={reason}
            onChange={(event) => setReason(event.target.value)}
            disabled={rejecting}
            maxLength={300}
          />
        </Field>
        {rejectError ? (
          <Alert tone="error" title="Could not reject payment">
            {rejectError}
          </Alert>
        ) : null}
      </div>
    </Modal>
  );
}
