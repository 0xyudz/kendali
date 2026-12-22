"use client";

import { PieChart, Plus, Save, Trash2 } from "lucide-react";
import { useEffect, useState } from "react";
import type { useActionFlow } from "@/components/feature/ActionFlow";
import { Badge } from "@/components/ui/Badge";
import { Button } from "@/components/ui/Button";
import { Card, CardHeader } from "@/components/ui/Card";
import { Field, Input } from "@/components/ui/Field";
import { bpsToPercent, parsePercentToBps } from "@/domain/money";
import { apiFetch, errorMessage } from "@/lib/api";
import type { AllocationRuleDTO, PreparedActionDTO } from "@/lib/dto";
import { formatBpsPercent } from "@/lib/format";

const MAX_RULES = 20;

interface RuleRow {
  key: string;
  label: string;
  destination: string;
  percent: string;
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

interface AllocationRulesPanelProps {
  /** Rules as read from the contract; the editor resets to these. */
  chainRules: AllocationRuleDTO[];
  unit: string;
  flow: ReturnType<typeof useActionFlow>;
  /** True while an allocation execution is in flight, so edits wait for it. */
  executing: boolean;
  /** Reloads page data after rules are saved or cleared on-chain. */
  onRefresh: () => Promise<void>;
}

/**
 * The two rule cards side by side: what the contract currently holds, and the
 * editor that replaces it. Both sign through the shared action flow.
 */
export function AllocationRulesPanel({
  chainRules,
  unit,
  flow,
  executing,
  onRefresh,
}: AllocationRulesPanelProps) {
  const [rows, setRows] = useState<RuleRow[]>(() => rowsFromRules(chainRules));
  const busy = flow.busy || executing;

  // A refresh brings new rules from the chain; drop any unsaved local edits.
  useEffect(() => {
    setRows(rowsFromRules(chainRules));
  }, [chainRules]);

  const { valid: percentsValid, totalBps } = evaluateTotal(rows);
  const totalIsHundred = percentsValid && totalBps === 10_000;

  function updateRow(key: string, patch: Partial<RuleRow>) {
    setRows((current) => current.map((row) => (row.key === key ? { ...row, ...patch } : row)));
  }

  function addRow() {
    if (rows.length >= MAX_RULES) return;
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
        await onRefresh();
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
        await onRefresh();
      }
    } catch (error) {
      flow.fail(errorMessage(error));
    }
  }

  return (
    <div className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_minmax(0,1.15fr)]">
      <Card padding="lg">
        <CardHeader
          icon={<PieChart className="h-5 w-5" />}
          title="Current on-chain rules"
          description="Read live from the treasury contract."
          action={<Badge tone="lime">{unit}</Badge>}
        />
        {chainRules.length === 0 ? (
          <div className="mt-5 rounded-xl bg-canvas-soft p-5 text-sm leading-5 text-body">
            No allocation rules are stored on-chain yet. Define splits in the editor, save them with your wallet
            signature, then execute a split.
          </div>
        ) : (
          <ul className="mt-5 divide-y divide-ink/10">
            {chainRules.map((rule, index) => (
              <li
                key={`${rule.destination}-${index}`}
                className="flex items-start justify-between gap-4 py-3 first:pt-0"
              >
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
          <Button variant="secondary" size="sm" onClick={addRow} disabled={rows.length >= MAX_RULES || busy}>
            <Plus className="h-4 w-4" aria-hidden="true" />
            Add rule
          </Button>
          <span className="text-xs leading-4 text-body">{rows.length} of {MAX_RULES} rules</span>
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
  );
}
