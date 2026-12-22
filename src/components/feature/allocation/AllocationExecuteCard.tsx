"use client";

import { Play } from "lucide-react";
import { useEffect, useState } from "react";
import type { useActionFlow } from "@/components/feature/ActionFlow";
import { Alert } from "@/components/ui/Alert";
import { Badge } from "@/components/ui/Badge";
import { Button } from "@/components/ui/Button";
import { Card, CardHeader } from "@/components/ui/Card";
import { Field, Input } from "@/components/ui/Field";
import { apiFetch, errorMessage } from "@/lib/api";
import type { AllocationPreviewDTO, AllocationRuleDTO, PreparedActionDTO } from "@/lib/dto";
import { formatAmount, formatBpsPercent, shortenAddress } from "@/lib/format";

interface AllocationExecuteCardProps {
  /** On-chain rules the split is computed from; an empty list blocks execution. */
  chainRules: AllocationRuleDTO[];
  unit: string;
  balanceStroops: string | null;
  /** True while a previous execution is unresolved, so a second one is blocked. */
  hasPendingAction: boolean;
  flow: ReturnType<typeof useActionFlow>;
  /** True while this card's own execution request is in flight. */
  executing: boolean;
  onExecutingChange: (executing: boolean) => void;
  /** Reloads page data after an execution settles, whatever the outcome. */
  onRefresh: () => Promise<void>;
}

/**
 * Amount entry, server-side split preview and the wallet-signed execution. The
 * preview mirrors what the contract will do, so it is dropped whenever the
 * on-chain rules change underneath it.
 */
export function AllocationExecuteCard({
  chainRules,
  unit,
  balanceStroops,
  hasPendingAction,
  flow,
  executing,
  onExecutingChange,
  onRefresh,
}: AllocationExecuteCardProps) {
  const [amount, setAmount] = useState("");
  const [previewing, setPreviewing] = useState(false);
  const [preview, setPreview] = useState<AllocationPreviewDTO | null>(null);
  const [previewError, setPreviewError] = useState<string | null>(null);
  const busy = flow.busy || executing;

  // A preview is only valid for the rule set it was computed from. Rules change
  // only through a signed save/clear followed by a refresh, so comparing the
  // rule contents is enough to drop a stale preview without touching the state
  // on unrelated refreshes.
  const rulesFingerprint = chainRules
    .map((rule) => `${rule.label}:${rule.destination}:${rule.bps}`)
    .join("|");
  useEffect(() => {
    setPreview(null);
  }, [rulesFingerprint]);

  async function handlePreview() {
    setPreviewError(null);
    setPreview(null);
    setPreviewing(true);
    try {
      const response = await apiFetch<{ preview: AllocationPreviewDTO }>("/api/allocations/preview", {
        method: "POST",
        body: { amount: amount.trim() },
      });
      setPreview(response.preview);
    } catch (error) {
      setPreviewError(errorMessage(error));
    } finally {
      setPreviewing(false);
    }
  }

  async function handleExecute() {
    flow.clear();
    onExecutingChange(true);
    try {
      const response = await apiFetch<{ action: PreparedActionDTO }>(
        "/api/allocations/execute/prepare",
        {
          method: "POST",
          body: { amount: amount.trim() },
        },
      );
      const result = await flow.run(response.action);
      if (result?.status === "CONFIRMED") {
        flow.succeed(`Allocation of ${amount.trim()} ${unit} confirmed on-chain. A receipt was created.`);
        setAmount("");
        setPreview(null);
      }
    } catch (error) {
      flow.fail(errorMessage(error));
    } finally {
      onExecutingChange(false);
      await onRefresh();
    }
  }

  return (
    <Card padding="lg">
      <CardHeader
        icon={<Play className="h-5 w-5" />}
        title="Execute an allocation"
        description="Move funds from the treasury to every destination in the on-chain rules in one transaction. The owner must sign; agents cannot execute allocations."
        action={
          balanceStroops !== null ? (
            <Badge tone="outline">
              Treasury balance: {formatAmount(balanceStroops)} {unit}
            </Badge>
          ) : null
        }
      />

      {chainRules.length === 0 ? (
        <p className="mt-5 text-sm leading-5 text-body">
          Save allocation rules on-chain first. The contract can only split funds when rules are configured.
        </p>
      ) : (
        <div className="mt-6 space-y-4">
          <div className="flex flex-col gap-3 sm:flex-row sm:items-end">
            <Field
              label={`Total amount to allocate (${unit})`}
              htmlFor="allocation-amount"
              hint="The full amount is split across the on-chain rules. The treasury must hold enough balance."
              className="flex-1"
            >
              <Input
                id="allocation-amount"
                inputMode="decimal"
                placeholder="100"
                value={amount}
                onChange={(event) => {
                  setAmount(event.target.value);
                  setPreview(null);
                }}
                disabled={busy}
              />
            </Field>
            <Button
              variant="secondary"
              onClick={handlePreview}
              loading={previewing}
              disabled={amount.trim().length === 0 || busy}
            >
              Preview split
            </Button>
          </div>

          {previewError ? (
            <Alert tone="error" title="Could not preview allocation">
              {previewError}
            </Alert>
          ) : null}

          {preview ? (
            <div className="rounded-lg bg-canvas-soft p-4">
              <div className="flex flex-wrap items-center gap-2">
                <Badge tone={preview.sufficientBalance ? "positive" : "negative"}>
                  {preview.sufficientBalance ? "Sufficient balance" : "Insufficient balance"}
                </Badge>
                <Badge tone="dark">
                  Total {formatAmount(preview.totalAmountStroops)} {unit}
                </Badge>
                <Badge tone="outline">
                  Treasury holds {formatAmount(preview.balanceStroops)} {unit}
                </Badge>
              </div>
              <div className="mt-4 overflow-x-auto">
                <table className="w-full min-w-[520px] text-left text-sm">
                  <thead>
                    <tr className="border-b border-ink/15 text-xs font-semibold uppercase tracking-[0.1em] text-body">
                      <th className="pb-2 pr-4">Label</th>
                      <th className="pb-2 pr-4">Destination</th>
                      <th className="pb-2 pr-4">Share</th>
                      <th className="pb-2 text-right">Amount ({unit})</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-ink/10">
                    {preview.distributions.map((share, index) => (
                      <tr key={`${share.destination}-${index}`}>
                        <td className="py-2 pr-4 font-semibold text-ink">{share.label}</td>
                        <td className="py-2 pr-4 font-mono text-xs text-body" title={share.destination}>
                          {shortenAddress(share.destination, 6, 6)}
                        </td>
                        <td className="py-2 pr-4 text-body">{formatBpsPercent(share.bps)}</td>
                        <td className="py-2 text-right font-semibold text-ink">
                          {formatAmount(share.amountStroops)}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              {!preview.sufficientBalance ? (
                <p className="mt-3 text-sm font-semibold leading-5 text-negative-darkest">
                  The treasury balance is lower than the requested amount. Deposit funds before executing.
                </p>
              ) : null}
            </div>
          ) : null}

          <div className="flex flex-col-reverse gap-3 border-t border-ink/10 pt-5 sm:flex-row sm:justify-end">
            <Button
              onClick={handleExecute}
              loading={busy}
              disabled={
                hasPendingAction ||
                amount.trim().length === 0 ||
                (preview !== null && !preview.sufficientBalance)
              }
            >
              {!busy ? <Play className="h-4 w-4" aria-hidden="true" /> : null}
              Sign & execute allocation
            </Button>
          </div>
        </div>
      )}
    </Card>
  );
}
