"use client";

import { History } from "lucide-react";
import { Badge } from "@/components/ui/Badge";
import { Card, CardHeader } from "@/components/ui/Card";
import { ExplorerLink } from "@/components/ui/Misc";
import type { AllocationRunDTO, AllocationRuleSetDTO } from "@/lib/dto";
import { formatAmount, formatBpsPercent, formatDateTime, shortenAddress, shortenHash } from "@/lib/format";
import { runStatusTone } from "@/lib/status";

interface AllocationHistoryProps {
  runs: AllocationRunDTO[];
  ruleSets: AllocationRuleSetDTO[];
}

/**
 * Read-only audit trail: executed splits with their per-destination shares and
 * the confirmed versions of the on-chain rule set.
 */
export function AllocationHistory({ runs, ruleSets }: AllocationHistoryProps) {
  return (
    <div className="grid gap-6 lg:grid-cols-2">
      <Card padding="lg">
        <CardHeader
          icon={<History className="h-5 w-5" />}
          title="Allocation runs"
          description="Executed splits and their transaction hashes."
        />
        {runs.length === 0 ? (
          <p className="mt-4 text-sm leading-5 text-body">No allocation runs yet.</p>
        ) : (
          <ul className="mt-5 divide-y divide-ink/10">
            {runs.map((run) => (
              <li key={run.id} className="py-4 first:pt-0 last:pb-0">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <p className="text-base font-semibold leading-6 text-ink">
                    {formatAmount(run.totalAmountStroops)} {run.assetCode}
                  </p>
                  <Badge tone={runStatusTone(run.status)}>{run.status}</Badge>
                </div>
                <p className="mt-1 text-sm leading-5 text-body">{formatDateTime(run.createdAt)}</p>
                <ul className="mt-2 space-y-1 text-sm leading-5 text-body">
                  {run.distributions.map((share, index) => (
                    <li key={`${share.destination}-${index}`} className="flex flex-wrap justify-between gap-2">
                      <span>
                        {share.label} · {formatBpsPercent(share.bps)} ·{" "}
                        <span className="font-mono text-xs" title={share.destination}>
                          {shortenAddress(share.destination, 6, 6)}
                        </span>
                      </span>
                      <span className="font-semibold text-ink">
                        {formatAmount(share.amountStroops)} {run.assetCode}
                      </span>
                    </li>
                  ))}
                </ul>
                {run.failureReason ? (
                  <p className="mt-2 text-sm leading-5 text-negative-darkest">{run.failureReason}</p>
                ) : null}
                {run.explorerUrl && run.txHash ? (
                  <div className="mt-2">
                    <ExplorerLink href={run.explorerUrl}>{shortenHash(run.txHash)}</ExplorerLink>
                  </div>
                ) : null}
              </li>
            ))}
          </ul>
        )}
      </Card>

      <Card padding="lg">
        <CardHeader
          icon={<History className="h-5 w-5" />}
          title="Rule-set history"
          description="Confirmed versions of your on-chain allocation rules."
        />
        {ruleSets.length === 0 ? (
          <p className="mt-4 text-sm leading-5 text-body">No rule sets have been confirmed yet.</p>
        ) : (
          <ul className="mt-5 divide-y divide-ink/10">
            {ruleSets.map((ruleSet) => (
              <li key={ruleSet.id} className="py-4 first:pt-0 last:pb-0">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <p className="text-base font-semibold leading-6 text-ink">Version {ruleSet.version}</p>
                  <Badge tone={ruleSet.active ? "positive" : "neutral"} className="px-2 py-0.5 text-xs">
                    {ruleSet.active ? "Active" : "Inactive"}
                  </Badge>
                </div>
                <p className="mt-1 text-sm leading-5 text-body">
                  {ruleSet.rules.map((rule) => `${rule.label} ${formatBpsPercent(rule.bps)}`).join(" · ")}
                </p>
                <div className="mt-1.5 flex flex-wrap items-center gap-4">
                  <span className="text-sm leading-5 text-body">{formatDateTime(ruleSet.createdAt)}</span>
                  {ruleSet.explorerUrl && ruleSet.txHash ? (
                    <ExplorerLink href={ruleSet.explorerUrl}>{shortenHash(ruleSet.txHash)}</ExplorerLink>
                  ) : (
                    <span className="text-sm text-body">Awaiting first execution</span>
                  )}
                </div>
              </li>
            ))}
          </ul>
        )}
      </Card>
    </div>
  );
}
