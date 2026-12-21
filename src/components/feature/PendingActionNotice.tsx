"use client";

import { CheckCircle2, RefreshCw } from "lucide-react";
import type { useActionFlow } from "@/components/feature/ActionFlow";
import { Alert } from "@/components/ui/Alert";
import { Button } from "@/components/ui/Button";
import { apiFetch, errorMessage } from "@/lib/api";
import type { ActionResultDTO, PendingActionDTO, PreparedActionDTO } from "@/lib/dto";
import { formatDateTime, shortenHash } from "@/lib/format";

interface PendingActionNoticeProps {
  pending: PendingActionDTO;
  /** Kind of the prepared action, required to rebuild the resume payload. */
  kind: PreparedActionDTO["kind"];
  flow: ReturnType<typeof useActionFlow>;
  /** What this action does, for example "treasury deployment". */
  subject: string;
  /** Shown once the action is confirmed on-chain. */
  confirmedMessage: string;
  /** Called after the action reaches a terminal status so the page can refresh. */
  onSettled: () => Promise<void> | void;
}

/**
 * Lets the owner finish an action that was interrupted mid-flight (page reload,
 * closed tab, lost response). A PREPARED action can be signed again; a
 * SUBMITTING/SUBMITTED action is reconciled against the network. Without this
 * the single-flight claim would block the page until the action expired.
 */
export function PendingActionNotice({
  pending,
  kind,
  flow,
  subject,
  confirmedMessage,
  onSettled,
}: PendingActionNoticeProps) {
  const inFlight = pending.status === "SUBMITTING" || pending.status === "SUBMITTED";
  const ownerCanSign = pending.preparedBy === "OWNER";
  const busy = flow.busy;

  async function handleResume() {
    flow.clear();
    try {
      const resumed: PreparedActionDTO = {
        actionId: pending.actionId,
        kind,
        hash: pending.hash,
        xdr: pending.xdr,
        expiresAt: pending.expiresAt,
        networkPassphrase: pending.networkPassphrase,
      };
      const result = await flow.run(resumed);
      if (result?.status === "CONFIRMED") {
        flow.succeed(confirmedMessage);
      }
      await onSettled();
    } catch (error) {
      flow.fail(errorMessage(error));
    }
  }

  async function handleReconcile() {
    flow.clear();
    try {
      const reconciled = await apiFetch<ActionResultDTO>(`/api/actions/${pending.actionId}`);
      if (reconciled.status === "CONFIRMED") {
        flow.succeed(confirmedMessage);
      } else if (reconciled.status === "FAILED" || reconciled.status === "EXPIRED") {
        flow.fail(reconciled.error ?? `The ${subject} did not succeed.`);
      } else {
        flow.succeed(
          `The ${subject} is still waiting for ledger confirmation. Check again in a moment.`,
        );
      }
    } catch (error) {
      flow.fail(errorMessage(error));
    } finally {
      await onSettled();
    }
  }

  return (
    <Alert
      tone="warning"
      title={
        inFlight
          ? `A ${subject} transaction was submitted and is awaiting confirmation`
          : `A ${subject} transaction is waiting for a signature`
      }
      action={
        inFlight ? (
          <Button variant="secondary" size="sm" onClick={handleReconcile} loading={busy}>
            {!busy ? <RefreshCw className="h-4 w-4" aria-hidden="true" /> : null}
            Reconcile
          </Button>
        ) : ownerCanSign ? (
          <Button size="sm" onClick={handleResume} loading={busy}>
            {!busy ? <CheckCircle2 className="h-4 w-4" aria-hidden="true" /> : null}
            Resume signing
          </Button>
        ) : null
      }
    >
      {inFlight
        ? `Transaction ${shortenHash(pending.hash)} is on the network. Use Reconcile to read its final status.`
        : ownerCanSign
          ? `It expires ${formatDateTime(pending.expiresAt)}. Resume to sign it with your wallet instead of preparing a new one.`
          : `Your agent prepared it and must submit it. It expires ${formatDateTime(pending.expiresAt)}.`}
    </Alert>
  );
}
