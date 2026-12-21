"use client";

import {
  History,
  PieChart,
  Play,
  Plus,
  RefreshCw,
  Save,
  Trash2,
} from "lucide-react";
import Link from "next/link";
import { useState } from "react";
import { ActionFeedback, useActionFlow } from "@/components/feature/ActionFlow";
import { PendingActionNotice } from "@/components/feature/PendingActionNotice";
import { Alert } from "@/components/ui/Alert";
import { Badge } from "@/components/ui/Badge";
import { Button, buttonClasses } from "@/components/ui/Button";
import { Card, CardHeader } from "@/components/ui/Card";
import { EmptyState } from "@/components/ui/EmptyState";
import { Field, Input } from "@/components/ui/Field";
import { ExplorerLink, PageHeader } from "@/components/ui/Misc";
import { apiFetch, errorMessage } from "@/lib/api";
import { bpsToPercent, parsePercentToBps } from "@/domain/money";
import type {
  AllocationPageData,
  AllocationPreviewDTO,
  AllocationRuleDTO,
  PreparedActionDTO,
} from "@/lib/dto";
import {
  formatAmount,
  formatBpsPercent,
  formatDateTime,
  shortenAddress,
  shortenHash,
} from "@/lib/format";
import { runStatusTone } from "@/lib/status";

interface RuleRow {
  key: string;
  label: string;
  destination: string;
  percent: string;
}

interface AllocationClientProps {
  initial: AllocationPageData;
  address: string;
  assetCode: string | null;
}

let rowCounter = 0;
function newRow(): RuleRow {
  rowCounter += 1;
  return { key: `row-${rowCounter}`, label: "", destination: "", percent: "" };
}

function rowsFromRules(rules: AllocationRuleDTO[]): RuleRow[] {
  if (rules.length === 0) return [newRow()];
  return rules.map((rule, index) => ({
    key: `chain-${index}-${rule.destination}-${rule.bps}`,
    label: rule.label,
    destination: rule.destination,
    percent: bpsToPercent(rule.bps),
  }));
}

function evaluateTotal(rows: RuleRow[]): { valid: boolean; totalBps: number } {
  let total = 0;
  for (const row of rows) {
    try {
      total += parsePercentToBps(row.percent);
    } catch {
      return { valid: false, totalBps: 0 };
    }
  }
  return { valid: true, totalBps: total };
}

export function AllocationClient({ initial, address, assetCode }: AllocationClientProps) {
  const [data, setData] = useState<AllocationPageData>(initial);
  const [rows, setRows] = useState<RuleRow[]>(() => rowsFromRules(initial.chainRules));
  const [refreshing, setRefreshing] = useState(false);
  const [refreshError, setRefreshError] = useState<string | null>(null);
  const flow = useActionFlow(address);

  const [amount, setAmount] = useState("");
  const [previewing, setPreviewing] = useState(false);
  const [preview, setPreview] = useState<AllocationPreviewDTO | null>(null);
  const [previewError, setPreviewError] = useState<string | null>(null);
  const [executing, setExecuting] = useState(false);

  const hasTreasury = Boolean(assetCode);
  const unit = assetCode ?? "USDC";
  const { valid: percentsValid, totalBps } = evaluateTotal(rows);
  const totalIsHundred = percentsValid && totalBps === 10_000;
  const chainRules = data.chainRules;

  async function refresh() {
    setRefreshing(true);
    setRefreshError(null);
    try {
      const fresh = await apiFetch<AllocationPageData>("/api/allocations");
      setData(fresh);
      setRows(rowsFromRules(fresh.chainRules));
    } catch (error) {
      setRefreshError(errorMessage(error));
    } finally {
      setRefreshing(false);
    }
  }

  function updateRow(key: string, patch: Partial<RuleRow>) {
    setRows((current) => current.map((row) => (row.key === key ? { ...row, ...patch } : row)));
  }

  function addRow() {
    if (rows.length >= 20) return;
    setRows((current) => [...current, newRow()]);
  }

  function removeRow(key: string) {
    setRows((current) => (current.length <= 1 ? current : current.filter((row) => row.key !== key)));
  }

  function handleResetRows() {
    setRows(rowsFromRules(chainRules));
    flow.clear();
  }

  async function handleSaveRules() {
    flow.clear();
    try {
      const action = await apiFetch<PreparedActionDTO>("/api/allocations/rules/prepare", {
        method: "POST",
        body: {
          rules: rows.map((row) => ({
            label: row.label.trim(),
            destination: row.destination.trim(),
            percent: row.percent.trim(),
          })),
        },
      });
      const result = await flow.run(action);
      if (result?.status === "CONFIRMED") {
        flow.succeed("Allocation rules saved on-chain. New splits use these percentages.");
        setPreview(null);
        await refresh();
      }
    } catch (error) {
      flow.fail(errorMessage(error));
    }
  }

  async function handleClearRules() {
    flow.clear();
    try {
      const action = await apiFetch<PreparedActionDTO>("/api/allocations/rules/clear", {
        method: "POST",
      });
      const result = await flow.run(action);
      if (result?.status === "CONFIRMED") {
        flow.succeed("Allocation rules cleared on-chain.");
        setPreview(null);
        await refresh();
      }
    } catch (error) {
      flow.fail(errorMessage(error));
    }
  }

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
    setExecuting(true);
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
      setExecuting(false);
      await refresh();
    }
  }

  const busy = flow.busy || executing;

  if (!hasTreasury) {
    return (
      <div className="space-y-6">
        <PageHeader
          eyebrow="Revenue Allocation"
          title="Split treasury revenue by rule"
          description="Define percentage splits on-chain, preview how any amount divides across destinations, and execute the split in one signed transaction."
        />
        <Card padding="lg">
          <EmptyState
            icon={PieChart}
            title="No treasury yet"
            description="Deploy your treasury before configuring allocation rules. Splits are stored in and executed by your treasury contract."
            action={
              <Link href="/treasury" className={buttonClasses("primary", "md")}>
                Go to Treasury
              </Link>
            }
          />
        </Card>
      </div>
    );
  }

  return (
    <div className="space-y-6">
      <PageHeader
        eyebrow="Revenue Allocation"
        title="Split treasury revenue by rule"
        description="Allocation rules live in your Soroban treasury contract. The contract splits any amount using largest-remainder rounding so every stroop is accounted for, and only the owner can trigger a split."
        actions={
          <Button variant="tertiary" size="sm" onClick={refresh} loading={refreshing}>
            {!refreshing ? <RefreshCw className="h-4 w-4" aria-hidden="true" /> : null}
            Refresh
          </Button>
        }
      />

      {refreshError ? (
        <Alert tone="error" title="Could not refresh allocations">
          {refreshError}
        </Alert>
      ) : null}
      {data.chainError ? (
        <Alert tone="error" title="Could not read on-chain allocation rules">
          {data.chainError}
        </Alert>
      ) : null}
      <ActionFeedback progress={flow.progress} error={flow.error} />
      {data.pendingAction ? (
        <PendingActionNotice
          pending={data.pendingAction}
          kind="EXECUTE_ALLOCATION"
          flow={flow}
          subject="allocation execution"
          confirmedMessage="Allocation settled on-chain. A receipt was created."
          onSettled={refresh}
        />
      ) : null}

      <div className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_minmax(0,1.15fr)]">
        <Card padding="lg">
          <CardHeader
            icon={<PieChart className="h-5 w-5" />}
            title="Current on-chain rules"
            description="Read live from the treasury contract."
            action={
              <Badge tone="lime">{unit}</Badge>
            }
          />
          {chainRules.length === 0 ? (
            <div className="mt-5 rounded-xl bg-canvas-soft p-5 text-sm leading-5 text-body">
              No allocation rules are stored on-chain yet. Define splits in the editor, save them with your wallet
              signature, then execute a split.
            </div>
          ) : (
            <ul className="mt-5 divide-y divide-ink/10">
              {chainRules.map((rule, index) => (
                <li key={`${rule.destination}-${index}`} className="flex items-start justify-between gap-4 py-3 first:pt-0">
                  <div className="min-w-0">
                    <p className="text-base font-semibold leading-6 text-ink">{rule.label}</p>
                    <p className="break-all font-mono text-xs text-body">{rule.destination}</p>
                  </div>
                  <span className="shrink-0 font-display text-xl font-semibold text-ink">
                    {formatBpsPercent(rule.bps)}
                  </span>
                </li>
              ))}
            </ul>
          )}
          {chainRules.length > 0 ? (
            <div className="mt-5 flex flex-wrap items-center justify-between gap-3 border-t border-ink/10 pt-5">
              <p className="text-xs leading-4 text-body">
                Clearing removes all rules on-chain. Existing receipts are not affected.
              </p>
              <Button variant="tertiary" size="sm" onClick={handleClearRules} loading={flow.busy && !executing}>
                Clear on-chain rules
              </Button>
            </div>
          ) : null}
        </Card>

        <Card padding="lg">
          <CardHeader
            icon={<Save className="h-5 w-5" />}
            title="Edit allocation rules"
            description="Labels are 1–40 bytes, destinations are Stellar account or contract addresses (not the treasury itself), and percentages must total exactly 100%."
            action={
              <Badge tone={totalIsHundred ? "positive" : percentsValid ? "negative" : "neutral"}>
                {percentsValid ? `Total ${bpsToPercent(totalBps)}%` : "Enter percentages"}
              </Badge>
            }
          />
          <div className="mt-5 space-y-3">
            {rows.map((row, index) => (
              <div key={row.key} className="rounded-xl border border-ink/10 p-3">
                <div className="grid gap-3 sm:grid-cols-[minmax(0,1fr)_minmax(0,1.4fr)_100px_auto] sm:items-end">
                  <Field label={`Label ${index + 1}`} htmlFor={`${row.key}-label`}>
                    <Input
                      id={`${row.key}-label`}
                      placeholder="Operations"
                      value={row.label}
                      onChange={(event) => updateRow(row.key, { label: event.target.value })}
                      disabled={busy}
                    />
                  </Field>
                  <Field label="Destination" htmlFor={`${row.key}-destination`}>
                    <Input
                      id={`${row.key}-destination`}
                      className="font-mono text-sm"
                      placeholder="G…"
                      value={row.destination}
                      onChange={(event) => updateRow(row.key, { destination: event.target.value })}
                      disabled={busy}
                    />
                  </Field>
                  <Field label="Percent" htmlFor={`${row.key}-percent`}>
                    <Input
                      id={`${row.key}-percent`}
                      inputMode="decimal"
                      placeholder="40"
                      value={row.percent}
                      onChange={(event) => updateRow(row.key, { percent: event.target.value })}
                      disabled={busy}
                    />
                  </Field>
                  <button
                    type="button"
                    onClick={() => removeRow(row.key)}
                    disabled={rows.length <= 1 || busy}
                    aria-label={`Remove rule ${index + 1}`}
                    title="Remove rule"
                    className="flex h-12 w-12 items-center justify-center rounded-md bg-canvas-soft text-ink transition-colors hover:bg-primary-pale disabled:cursor-not-allowed disabled:opacity-40"
                  >
                    <Trash2 className="h-4 w-4" aria-hidden="true" />
                  </button>
                </div>
              </div>
            ))}
          </div>
          <div className="mt-4 flex flex-wrap items-center gap-3">
            <Button variant="secondary" size="sm" onClick={addRow} disabled={rows.length >= 20 || busy}>
              <Plus className="h-4 w-4" aria-hidden="true" />
              Add rule
            </Button>
            <span className="text-xs leading-4 text-body">{rows.length} of 20 rules</span>
          </div>
          {!totalIsHundred ? (
            <p className="mt-3 text-sm font-semibold leading-5 text-negative-darkest">
              {percentsValid
                ? `Percentages currently add up to ${bpsToPercent(totalBps)}%. They must total exactly 100% before saving.`
                : "Every rule needs a percentage between 0% and 100% with at most two decimal places."}
            </p>
          ) : null}
          <div className="mt-5 flex flex-col-reverse gap-3 border-t border-ink/10 pt-5 sm:flex-row sm:justify-end">
            <Button variant="tertiary" onClick={handleResetRows} disabled={busy}>
              Reset to on-chain rules
            </Button>
            <Button onClick={handleSaveRules} loading={flow.busy && !executing} disabled={!totalIsHundred || busy}>
              Sign & save rules on-chain
            </Button>
          </div>
        </Card>
      </div>

      <Card padding="lg">
        <CardHeader
          icon={<Play className="h-5 w-5" />}
          title="Execute an allocation"
          description="Move funds from the treasury to every destination in the on-chain rules in one transaction. The owner must sign; agents cannot execute allocations."
          action={
            data.balanceStroops !== null ? (
              <Badge tone="outline">
                Treasury balance: {formatAmount(data.balanceStroops)} {unit}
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
                  onChange={(event) => { setAmount(event.target.value); setPreview(null); }}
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
                  Boolean(data.pendingAction) ||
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

      <div className="grid gap-6 lg:grid-cols-2">
        <Card padding="lg">
          <CardHeader
            icon={<History className="h-5 w-5" />}
            title="Allocation runs"
            description="Executed splits and their transaction hashes."
          />
          {data.runs.length === 0 ? (
            <p className="mt-4 text-sm leading-5 text-body">No allocation runs yet.</p>
          ) : (
            <ul className="mt-5 divide-y divide-ink/10">
              {data.runs.map((run) => (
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
          {data.ruleSets.length === 0 ? (
            <p className="mt-4 text-sm leading-5 text-body">No rule sets have been confirmed yet.</p>
          ) : (
            <ul className="mt-5 divide-y divide-ink/10">
              {data.ruleSets.map((ruleSet) => (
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
    </div>
  );
}
