"use client";

import { History, RefreshCw, Save, ShieldCheck } from "lucide-react";
import Link from "next/link";
import { useState } from "react";
import { ActionFeedback, useActionFlow } from "@/components/feature/ActionFlow";
import {
  PolicyFields,
  policyFormFromDTO,
  policyFormToPayload,
  type PolicyFormState,
} from "@/components/feature/PolicyFields";
import { Alert } from "@/components/ui/Alert";
import { Badge } from "@/components/ui/Badge";
import { Button, buttonClasses } from "@/components/ui/Button";
import { Card, CardHeader } from "@/components/ui/Card";
import { EmptyState } from "@/components/ui/EmptyState";
import { ExplorerLink, PageHeader, Stat } from "@/components/ui/Misc";
import { apiFetch, errorMessage } from "@/lib/api";
import type { PoliciesPageData, PreparedActionDTO } from "@/lib/dto";
import {
  describeHours,
  formatAmount,
  formatDateTime,
  shortenHash,
} from "@/lib/format";

interface PoliciesClientProps {
  initial: PoliciesPageData;
  address: string;
  assetCode: string;
}

export function PoliciesClient({ initial, address, assetCode }: PoliciesClientProps) {
  const [data, setData] = useState<PoliciesPageData>(initial);
  const [form, setForm] = useState<PolicyFormState | null>(
    initial.policy ? policyFormFromDTO(initial.policy) : null,
  );
  const [refreshing, setRefreshing] = useState(false);
  const [refreshError, setRefreshError] = useState<string | null>(null);
  const flow = useActionFlow(address);

  const policy = data.policy;

  async function refresh() {
    setRefreshing(true);
    setRefreshError(null);
    try {
      const fresh = await apiFetch<PoliciesPageData>("/api/policies");
      setData(fresh);
      if (fresh.policy) setForm(policyFormFromDTO(fresh.policy));
    } catch (error) {
      setRefreshError(errorMessage(error));
    } finally {
      setRefreshing(false);
    }
  }

  async function handleSave() {
    if (!form) return;
    flow.clear();
    try {
      const action = await apiFetch<PreparedActionDTO>("/api/policies/prepare", {
        method: "POST",
        body: policyFormToPayload(form),
      });
      const result = await flow.run(action);
      if (result?.status === "CONFIRMED") {
        flow.succeed("Spending policy updated on-chain. New payments are evaluated against it immediately.");
        await refresh();
      }
    } catch (error) {
      flow.fail(errorMessage(error));
    }
  }

  function handleReset() {
    if (policy) {
      setForm(policyFormFromDTO(policy));
      flow.clear();
    }
  }

  return (
    <div className="space-y-6">
      <PageHeader
        eyebrow="Spending Policies"
        title="Rules the contract enforces"
        description="Limits, approval thresholds, allowed hours and recipients are stored in your Soroban treasury contract. Every payment is checked on-chain against the policy you sign here."
        actions={
          <Button variant="tertiary" size="sm" onClick={refresh} loading={refreshing}>
            {!refreshing ? <RefreshCw className="h-4 w-4" aria-hidden="true" /> : null}
            Refresh
          </Button>
        }
      />

      {refreshError ? (
        <Alert tone="error" title="Could not refresh policy">
          {refreshError}
        </Alert>
      ) : null}
      <ActionFeedback progress={flow.progress} error={flow.error} />

      {data.chainError ? (
        <Alert
          tone="error"
          title="Could not read the on-chain policy"
          action={
            <Button variant="tertiary" size="sm" onClick={refresh} loading={refreshing}>
              Retry
            </Button>
          }
        >
          {data.chainError}
        </Alert>
      ) : null}

      {!policy && !data.chainError ? (
        <Card padding="lg">
          <EmptyState
            icon={ShieldCheck}
            title="No treasury yet"
            description="Deploy your treasury first. Its initial spending policy is created together with the contract, then you can update it here."
            action={
              <Link href="/treasury" className={buttonClasses("primary", "md")}>
                Go to Treasury
              </Link>
            }
          />
        </Card>
      ) : null}

      {policy && form ? (
        <>
          <Card padding="lg">
            <CardHeader
              icon={<ShieldCheck className="h-5 w-5" />}
              title="Current on-chain policy"
              description="Read live from the treasury contract."
              action={
                <div className="flex flex-wrap gap-2">
                  <Badge tone={policy.paused ? "warning" : policy.active ? "positive" : "neutral"}>
                    {policy.paused ? "Payments paused" : policy.active ? "Active" : "Inactive"}
                  </Badge>
                  <Badge tone="lime">{assetCode}</Badge>
                </div>
              }
            />
            <div className="mt-6 grid grid-cols-2 gap-x-4 gap-y-5 sm:grid-cols-4">
              <Stat label="Per-transaction" value={`${formatAmount(policy.perTxLimitStroops)} ${assetCode}`} />
              <Stat label="Daily limit" value={`${formatAmount(policy.dailyLimitStroops)} ${assetCode}`} />
              <Stat label="Spent today" value={`${formatAmount(policy.dailySpentStroops)} ${assetCode}`} hint="UTC day" />
              <Stat
                label="Approval threshold"
                value={`${formatAmount(policy.approvalThresholdStroops)} ${assetCode}`}
                hint="At or above needs approval"
              />
            </div>
            <div className="mt-6 grid gap-3 border-t border-ink/10 pt-5 text-sm leading-5 sm:grid-cols-2">
              <div className="flex items-start justify-between gap-4">
                <span className="text-body">Allowed hours</span>
                <span className="text-right font-semibold text-ink">
                  {describeHours(policy.startHour, policy.endHour)}
                </span>
              </div>
              <div className="flex items-start justify-between gap-4">
                <span className="text-body">Allowed recipients</span>
                <span className="text-right font-semibold text-ink">
                  {policy.allowedRecipients.length === 0
                    ? "Any valid recipient"
                    : `${policy.allowedRecipients.length} allowlisted`}
                </span>
              </div>
              {policy.allowedRecipients.length > 0 ? (
                <ul className="space-y-1 sm:col-span-2">
                  {policy.allowedRecipients.map((recipient) => (
                    <li key={recipient} className="break-all font-mono text-xs text-body">
                      {recipient}
                    </li>
                  ))}
                </ul>
              ) : null}
            </div>
          </Card>

          <Card padding="lg">
            <CardHeader
              icon={<Save className="h-5 w-5" />}
              title="Update policy"
              description="Changes take effect only after you sign the transaction and the contract confirms it. Pause state is managed from the Treasury page and is not changed here."
            />
            <div className="mt-6">
              <PolicyFields
                state={form}
                onChange={setForm}
                assetCode={assetCode}
                idPrefix="update"
                disabled={flow.busy}
              />
            </div>
            <div className="mt-6 flex flex-col-reverse gap-3 border-t border-ink/10 pt-5 sm:flex-row sm:justify-end">
              <Button variant="tertiary" onClick={handleReset} disabled={flow.busy}>
                Reset to on-chain values
              </Button>
              <Button onClick={handleSave} loading={flow.busy}>
                Sign & update policy
              </Button>
            </div>
          </Card>
        </>
      ) : null}

      <Card padding="lg">
        <CardHeader
          icon={<History className="h-5 w-5" />}
          title="Policy version history"
          description="Every confirmed policy change is recorded with its transaction hash."
        />
        {data.history.length === 0 ? (
          <p className="mt-4 text-sm leading-5 text-body">No confirmed policy versions have been recorded yet.</p>
        ) : (
          <div className="mt-5 overflow-x-auto">
            <table className="w-full min-w-[760px] text-left text-sm">
              <thead>
                <tr className="border-b border-ink/10 text-xs font-semibold uppercase tracking-[0.1em] text-body">
                  <th className="pb-3 pr-4">Version</th>
                  <th className="pb-3 pr-4">Limits ({assetCode})</th>
                  <th className="pb-3 pr-4">Hours</th>
                  <th className="pb-3 pr-4">Recipients</th>
                  <th className="pb-3 pr-4">Status</th>
                  <th className="pb-3 pr-4">Transaction</th>
                  <th className="pb-3">Recorded</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-ink/10">
                {data.history.map((version) => (
                  <tr key={version.id} className="align-top">
                    <td className="py-3 pr-4 font-semibold text-ink">v{version.version}</td>
                    <td className="py-3 pr-4 text-body">
                      <span className="block">Per tx: {formatAmount(version.perTxLimitStroops)}</span>
                      <span className="block">Daily: {formatAmount(version.dailyLimitStroops)}</span>
                      <span className="block">Threshold: {formatAmount(version.approvalThresholdStroops)}</span>
                    </td>
                    <td className="py-3 pr-4 text-body">{describeHours(version.startHour, version.endHour)}</td>
                    <td className="py-3 pr-4 text-body">
                      {version.allowedRecipients.length === 0
                        ? "Any"
                        : `${version.allowedRecipients.length} allowlisted`}
                    </td>
                    <td className="py-3 pr-4">
                      <div className="flex flex-wrap gap-1.5">
                        <Badge tone={version.active ? "positive" : "neutral"} className="px-2 py-0.5 text-xs">
                          {version.active ? "Active" : "Inactive"}
                        </Badge>
                        {version.paused ? (
                          <Badge tone="warning" className="px-2 py-0.5 text-xs">
                            Paused
                          </Badge>
                        ) : null}
                      </div>
                    </td>
                    <td className="py-3 pr-4">
                      {version.explorerUrl && version.txHash ? (
                        <ExplorerLink href={version.explorerUrl}>{shortenHash(version.txHash)}</ExplorerLink>
                      ) : (
                        <span className="text-body">—</span>
                      )}
                    </td>
                    <td className="whitespace-nowrap py-3 text-body">{formatDateTime(version.createdAt)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Card>
    </div>
  );
}
