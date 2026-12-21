"use client";

import { useCallback, useState } from "react";
import { Alert } from "@/components/ui/Alert";
import { errorMessage } from "@/lib/api";
import type { ActionResultDTO, PreparedActionDTO } from "@/lib/dto";
import { runPreparedAction, type ActionFlowProgress } from "@/lib/flow";

export interface RunActionOptions {
  submitPath?: string;
  getPath?: (actionId: string) => string;
}

/**
 * Client-side state machine for prepared on-chain actions: wallet signature,
 * submission, ledger polling and user-facing progress/error messages.
 */
export function useActionFlow(address: string) {
  const [busy, setBusy] = useState(false);
  const [progress, setProgress] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const clear = useCallback(() => {
    setProgress(null);
    setError(null);
  }, []);

  const fail = useCallback((message: string) => {
    setProgress(null);
    setError(message);
  }, []);

  const succeed = useCallback((message: string) => {
    setError(null);
    setProgress(message);
  }, []);

  const run = useCallback(
    async (action: PreparedActionDTO, options: RunActionOptions = {}): Promise<ActionResultDTO | null> => {
      setBusy(true);
      setError(null);
      setProgress(null);
      try {
        const result = await runPreparedAction(
          action,
          {
            address,
            submitPath: options.submitPath ?? `/api/actions/${action.actionId}/submit`,
            getPath: options.getPath ?? ((actionId) => `/api/actions/${actionId}`),
          },
          (update: ActionFlowProgress) => setProgress(update.message),
        );
        if (result.status === "CONFIRMED") {
          setProgress("Confirmed on the Stellar network.");
        } else {
          setProgress(null);
          setError(result.error ?? `Transaction ${result.status.toLowerCase().replace(/_/g, " ")}.`);
        }
        return result;
      } catch (caught) {
        setProgress(null);
        setError(errorMessage(caught));
        return null;
      } finally {
        setBusy(false);
      }
    },
    [address],
  );

  return { busy, progress, error, run, fail, succeed, clear };
}

export function ActionFeedback({
  progress,
  error,
  className,
}: {
  progress: string | null;
  error: string | null;
  className?: string;
}) {
  if (error) {
    return (
      <Alert tone="error" title="Action failed" className={className}>
        {error}
      </Alert>
    );
  }
  if (progress) {
    return (
      <Alert tone="info" className={className}>
        <span role="status">{progress}</span>
      </Alert>
    );
  }
  return null;
}
