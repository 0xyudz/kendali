"use client";

import {
  ArrowDownToLine,
  ArrowUpFromLine,
  Clock,
  History,
  Landmark,
  Pause,
  Play,
  RefreshCw,
  ShieldCheck,
} from "lucide-react";
import Link from "next/link";
import { useState } from "react";
import { ActionFeedback, useActionFlow } from "@/components/feature/ActionFlow";
import { PendingActionNotice } from "@/components/feature/PendingActionNotice";
import {
  EMPTY_POLICY_FORM,
  PolicyFields,
  policyFormToPayload,
  type PolicyFormState,
} from "@/components/feature/PolicyFields";
import { Alert } from "@/components/ui/Alert";
import { Badge } from "@/components/ui/Badge";
import { Button, buttonClasses } from "@/components/ui/Button";
import { Card, CardHeader } from "@/components/ui/Card";
import { CopyButton } from "@/components/ui/CopyButton";
import { EmptyState } from "@/components/ui/EmptyState";
import { Field, Input, Select } from "@/components/ui/Field";
import { ExplorerLink, PageHeader, Stat } from "@/components/ui/Misc";
import { Modal } from "@/components/ui/Modal";
import { apiFetch, errorMessage } from "@/lib/api";
import type { PreparedActionDTO, PublicConfigDTO, TreasuryPageData } from "@/lib/dto";
import {
  describeActivityType,
  describeHours,
  formatAmount,
  formatBalanceAmount,
  formatDateTime,
  shortenAddress,
  shortenHash,
} from "@/lib/format";

interface TreasuryClientProps {
  initial: TreasuryPageData;
  config: PublicConfigDTO;
  address: string;
}

export function TreasuryClient({ initial, config, address }: TreasuryClientProps) {
  const [data, setData] = useState<TreasuryPageData>(initial);
  const [refreshing, setRefreshing] = useState(false);
  const [refreshError, setRefreshError] = useState<string | null>(null);
  const flow = useActionFlow(address);

  // Create-treasury form
  const [assetCode, setAssetCode] = useState(config.assets[0]?.code ?? "USDC");
  const [policyForm, setPolicyForm] = useState<PolicyFormState>(EMPTY_POLICY_FORM);

  // Modal state
  const [depositOpen, setDepositOpen] = useState(false);
  const [depositAmount, setDepositAmount] = useState("");
  const [withdrawOpen, setWithdrawOpen] = useState(false);
  const [withdrawTo, setWithdrawTo] = useState("");
  const [withdrawAmount, setWithdrawAmount] = useState("");

  const treasury = data.treasury;
  const chain = data.chain;
  const policy = chain?.policy ?? null;

  async function refresh() {
    setRefreshing(true);
    setRefreshError(null);
    try {
      const fresh = await apiFetch<TreasuryPageData>("/api/treasury");
      setData(fresh);
    } catch (error) {
      setRefreshError(errorMessage(error));
    } finally {
      setRefreshing(false);
    }
  }

  async function handleCreate() {
    flow.clear();
    try {
      const action = await apiFetch<PreparedActionDTO>("/api/treasury/prepare", {
        method: "POST",
        body: { assetCode, ...policyFormToPayload(policyForm) },
      });
      const result = await flow.run(action);
      if (result?.status === "CONFIRMED") {
        flow.succeed(`Your ${assetCode} treasury is live on Stellar.`);
        setPolicyForm(EMPTY_POLICY_FORM);
        await refresh();
      }
    } catch (error) {
      flow.fail(errorMessage(error));
    }
  }

  async function handleDeposit() {
    flow.clear();
    const amount = depositAmount.trim();
    try {
      const action = await apiFetch<PreparedActionDTO>("/api/treasury/deposit/prepare", {
        method: "POST",
        body: { amount },
      });
      const result = await flow.run(action);
      if (result?.status === "CONFIRMED") {
        setDepositOpen(false);
        setDepositAmount("");
        flow.succeed(`Deposited ${amount} ${treasury?.assetCode ?? ""} into your treasury.`);
        await refresh();
      }
    } catch (error) {
      flow.fail(errorMessage(error));
    }
  }

  async function handleWithdraw() {
    flow.clear();
    const amount = withdrawAmount.trim();
    const to = withdrawTo.trim();
    try {
      const action = await apiFetch<PreparedActionDTO>("/api/treasury/withdraw/prepare", {
        method: "POST",
        body: { to, amount },
      });
      const result = await flow.run(action);
      if (result?.status === "CONFIRMED") {
        setWithdrawOpen(false);
        setWithdrawTo("");
        setWithdrawAmount("");
        flow.succeed(`Withdrew ${amount} ${treasury?.assetCode ?? ""} to ${shortenAddress(to)}.`);
        await refresh();
      }
    } catch (error) {
      flow.fail(errorMessage(error));
    }
  }

  async function handleTogglePaused() {
    if (!policy) return;
    flow.clear();
    const target = !policy.paused;
    try {
      const action = await apiFetch<PreparedActionDTO>("/api/treasury/pause/prepare", {
        method: "POST",
        body: { paused: target },
      });
      const result = await flow.run(action);
      if (result?.status === "CONFIRMED") {
        flow.succeed(
          target
            ? "Payments are paused. The contract will reject policy-checked payments until you resume."
            : "Payments are resumed. The on-chain policy is active again.",
        );
        await refresh();
      }
    } catch (error) {
      flow.fail(errorMessage(error));
    }
  }

  async function handleRenewState() {
    flow.clear();
    try {
      const action = await apiFetch<PreparedActionDTO>("/api/treasury/renew", { method: "POST" });
      const result = await flow.run(action);
      if (result?.status === "CONFIRMED") {
        const legacy = result.result?.keeperSupported === false;
        flow.succeed(
          result.result?.restored
            ? "Treasury state restored on-chain. The contract is usable again."
            : legacy
              ? "Instance TTL extended on-chain. This treasury was deployed from an older contract build without the keeper entrypoints, so only its instance lifetime was renewed."
              : "Treasury contract state renewed on-chain.",
        );
        await refresh();
      }
    } catch (error) {
      flow.fail(errorMessage(error));
    }
  }

  if (!treasury) {
    return (
      <div className="space-y-6">
        <PageHeader
          eyebrow="Treasury"
          title="Deploy your on-chain treasury"
          description="A Kendali treasury is a Soroban contract owned by your wallet. Its spending policy is enforced by the contract itself — not just this interface."
        />
        <ActionFeedback progress={flow.progress} error={flow.error} />
        {data.pendingAction ? (
          <PendingActionNotice
            pending={data.pendingAction}
            kind="CREATE_TREASURY"
            flow={flow}
            subject="treasury deployment"
            confirmedMessage={`Your ${assetCode} treasury is live on Stellar.`}
            onSettled={refresh}
          />
        ) : null}
        <Card padding="lg">
          <CardHeader
            icon={<Landmark className="h-5 w-5" />}
            title="Create your treasury"
            description="Choose the asset your treasury holds and set the initial policy. One owner can deploy one treasury; the asset is fixed once deployed."
          />
          <div className="mt-6 space-y-6">
            <Field
              label="Treasury asset"
              htmlFor="create-asset"
              hint="Deposits, payments and withdrawals use this asset. It cannot be changed after deployment."
            >
              <Select
                id="create-asset"
                value={assetCode}
                onChange={(event) => setAssetCode(event.target.value)}
                disabled={flow.busy}
              >
                {config.assets.map((asset) => (
                  <option key={asset.code} value={asset.code}>
                    {asset.code}
                    {asset.issuer ? ` · issued by ${shortenAddress(asset.issuer, 6, 6)}` : " · native Stellar asset"}
                  </option>
                ))}
              </Select>
            </Field>
            <PolicyFields
              state={policyForm}
              onChange={setPolicyForm}
              assetCode={assetCode}
              idPrefix="create"
              disabled={flow.busy}
            />
            <div className="flex flex-col gap-3 border-t border-ink/10 pt-5 sm:flex-row sm:items-center sm:justify-between">
              <p className="text-sm leading-5 text-body">
                Deploying asks your wallet to sign one Stellar transaction. The factory contract creates your
                treasury and records the policy on-chain.
              </p>
              <Button
                onClick={handleCreate}
                loading={flow.busy}
                disabled={Boolean(data.pendingAction)}
                className="shrink-0"
              >
                Create treasury on-chain
              </Button>
            </div>
          </div>
        </Card>
      </div>
    );
  }

  const remainingToday =
    policy && BigInt(policy.dailyLimitStroops) > BigInt(policy.dailySpentStroops)
      ? (BigInt(policy.dailyLimitStroops) - BigInt(policy.dailySpentStroops)).toString()
      : "0";
  const paused = policy?.paused ?? false;

  return (
    <div className="space-y-6">
      <PageHeader
        eyebrow="Treasury"
        title="Your on-chain treasury"
        description="Live balance and policy state read directly from your Soroban treasury contract."
        actions={
          <>
            <Button variant="tertiary" size="sm" onClick={refresh} loading={refreshing}>
              {!refreshing ? <RefreshCw className="h-4 w-4" aria-hidden="true" /> : null}
              Refresh
            </Button>
            <Button size="sm" onClick={() => { flow.clear(); setDepositOpen(true); }} disabled={flow.busy}>
              <ArrowDownToLine className="h-4 w-4" aria-hidden="true" />
              Deposit
            </Button>
            <Button
              variant="secondary"
              size="sm"
              onClick={() => { flow.clear(); setWithdrawOpen(true); }}
              disabled={flow.busy}
            >
              <ArrowUpFromLine className="h-4 w-4" aria-hidden="true" />
              Withdraw
            </Button>
          </>
        }
      />

      {refreshError ? (
        <Alert tone="error" title="Could not refresh treasury">
          {refreshError}
        </Alert>
      ) : null}
      <ActionFeedback progress={flow.progress} error={flow.error} />

      {data.chainError ? (
        <Alert
          tone="error"
          title="Could not read on-chain state"
          action={
            <Button variant="tertiary" size="sm" onClick={refresh} loading={refreshing}>
              Retry
            </Button>
          }
        >
          {data.chainError}
        </Alert>
      ) : null}

      <div className="grid gap-6 lg:grid-cols-[minmax(0,1.15fr)_minmax(0,1fr)]">
        <Card tone="dark" padding="lg" className="flex flex-col justify-between gap-6">
          <div>
            <div className="flex flex-wrap items-center justify-between gap-3">
              <p className="text-xs font-semibold uppercase tracking-[0.14em] text-canvas-soft/70">
                Available balance
              </p>
              <div className="flex items-center gap-2">
                <Badge tone={paused ? "warning" : policy && !policy.active ? "neutral" : "positive"}>
                  {paused ? "Payments paused" : policy && !policy.active ? "Policy inactive" : "Policy active"}
                </Badge>
                <Badge tone="lime">{treasury.assetCode}</Badge>
              </div>
            </div>
            <p className="mt-3 break-words font-display text-[44px] font-black leading-none tracking-[-0.04em] text-primary">
              {chain ? formatBalanceAmount(chain.balanceStroops) : "—"}
              <span className="ml-2 text-2xl font-semibold tracking-[-0.02em] text-canvas-soft">
                {treasury.assetCode}
              </span>
            </p>
            <p className="mt-3 text-sm leading-5 text-canvas-soft/75">
              {chain
                ? `On-chain balance read ${formatDateTime(chain.fetchedAt)}.`
                : "Balance unavailable until the contract can be reached."}
            </p>
          </div>

          <div className="space-y-3 border-t border-canvas-soft/15 pt-5 text-sm">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="text-canvas-soft/70">Treasury contract</span>
              <span className="flex items-center gap-2">
                <span className="font-mono text-xs text-canvas-soft" title={treasury.contractId}>
                  {shortenAddress(treasury.contractId, 8, 8)}
                </span>
                <CopyButton value={treasury.contractId} label="Copy contract address" className="h-8 w-8" />
              </span>
            </div>
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="text-canvas-soft/70">Owner</span>
              <span className="font-mono text-xs text-canvas-soft" title={treasury.ownerAddress}>
                {shortenAddress(treasury.ownerAddress, 8, 8)}
              </span>
            </div>
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="text-canvas-soft/70">Network</span>
              <span className="text-canvas-soft">{treasury.network}</span>
            </div>
            <div className="flex flex-wrap items-center gap-4 pt-1">
              <ExplorerLink href={treasury.explorerUrl} className="text-primary decoration-primary/40 hover:decoration-primary">
                View contract on Explorer
              </ExplorerLink>
            </div>
          </div>
        </Card>

        <Card padding="lg">
          <CardHeader
            icon={<ShieldCheck className="h-5 w-5" />}
            title="Spending policy"
            description="Enforced on-chain for every payment, allocation and agent action."
            action={
              <Link href="/policies" className={buttonClasses("tertiary", "sm")}>
                Edit policy
              </Link>
            }
          />
          {policy ? (
            <>
              <div className="mt-6 grid grid-cols-2 gap-x-4 gap-y-5">
                <Stat label="Per-transaction limit" value={`${formatAmount(policy.perTxLimitStroops)} ${treasury.assetCode}`} />
                <Stat label="Daily limit" value={`${formatAmount(policy.dailyLimitStroops)} ${treasury.assetCode}`} />
                <Stat label="Spent today (UTC)" value={`${formatAmount(policy.dailySpentStroops)} ${treasury.assetCode}`} />
                <Stat
                  label="Remaining today"
                  value={`${formatAmount(remainingToday)} ${treasury.assetCode}`}
                  hint="Resets at 00:00 UTC"
                />
                <Stat
                  label="Owner approval threshold"
                  value={`${formatAmount(policy.approvalThresholdStroops)} ${treasury.assetCode}`}
                  hint="At or above requires explicit approval"
                />
                <Stat label="Allowed hours" value={describeHours(policy.startHour, policy.endHour)} />
              </div>
              <div className="mt-6 space-y-3 border-t border-ink/10 pt-5 text-sm leading-5">
                <div className="flex items-start justify-between gap-4">
                  <span className="text-body">Allowed recipients</span>
                  <span className="text-right font-semibold text-ink">
                    {policy.allowedRecipients.length === 0
                      ? "Any valid recipient"
                      : `${policy.allowedRecipients.length} allowlisted`}
                  </span>
                </div>
                <div className="flex items-start justify-between gap-4">
                  <span className="text-body">Agents</span>
                  <span className="text-right font-semibold text-ink">
                    {data.activeAgentsCount} active of {data.agentsCount} registered
                  </span>
                </div>
                <div className="flex flex-wrap gap-2 pt-1">
                  <Link href="/payments" className={buttonClasses("primary", "sm")}>
                    New payment
                  </Link>
                  <Link href="/agents" className={buttonClasses("secondary", "sm")}>
                    Manage agents
                  </Link>
                  <Button
                    variant="tertiary"
                    size="sm"
                    onClick={handleTogglePaused}
                    loading={flow.busy}
                  >
                    {paused ? (
                      <Play className="h-4 w-4" aria-hidden="true" />
                    ) : (
                      <Pause className="h-4 w-4" aria-hidden="true" />
                    )}
                    {paused ? "Resume payments" : "Pause payments"}
                  </Button>
                </div>
              </div>
            </>
          ) : (
            <p className="mt-4 text-sm leading-5 text-body">
              Policy state is unavailable right now. Use Refresh or Retry to read it from the Stellar network.
            </p>
          )}
        </Card>
      </div>

      <Card padding="lg">
        <CardHeader
          icon={<Clock className="h-5 w-5" />}
          title="Contract state lifetime"
          description="Soroban archives contract state when its time-to-live runs out. Renewing keeps the treasury usable."
          action={
            <Button
              variant="tertiary"
              size="sm"
              onClick={handleRenewState}
              loading={flow.busy}
              disabled={!data.ttl}
            >
              <Clock className="h-4 w-4" aria-hidden="true" />
              {data.ttl?.archived ? "Restore state" : "Renew state"}
            </Button>
          }
        />
        {data.ttlError ? (
          <Alert tone="warning" title="Could not read the contract lifetime" className="mt-5">
            {data.ttlError}
          </Alert>
        ) : data.ttl ? (
          <div className="mt-6 space-y-4">
            {data.ttl.archived ? (
              <Alert tone="error" title="Treasury state is archived">
                The network archived this contract&apos;s state because its time-to-live ran out. Restore it to
                make the treasury usable again.
              </Alert>
            ) : data.ttl.needsRenewal ? (
              <Alert tone="warning" title="State renewal recommended">
                The contract state expires soon. Renew it now to avoid the network archiving your treasury.
              </Alert>
            ) : null}
            <div className="grid grid-cols-2 gap-x-4 gap-y-5 sm:grid-cols-3">
              <Stat
                label="State expires in"
                value={
                  data.ttl.archived
                    ? "Archived"
                    : data.ttl.remainingDays === null
                      ? "—"
                      : `${data.ttl.remainingDays} ${data.ttl.remainingDays === 1 ? "day" : "days"}`
                }
                hint={
                  data.ttl.remainingLedgers !== null
                    ? `${data.ttl.remainingLedgers.toLocaleString("en-US")} ledgers left`
                    : undefined
                }
              />
              <Stat
                label="Live until ledger"
                value={data.ttl.liveUntilLedgerSeq ? data.ttl.liveUntilLedgerSeq.toLocaleString("en-US") : "—"}
              />
              <Stat
                label="Latest ledger"
                value={data.ttl.latestLedger.toLocaleString("en-US")}
                hint={`Read ${formatDateTime(data.ttl.fetchedAt)}`}
              />
            </div>
            <p className="text-sm leading-5 text-body">
              Renewing calls the treasury&apos;s permissionless keeper entrypoint. It moves no funds and changes
              no policy; your wallet only signs to pay the network fee.
            </p>
          </div>
        ) : (
          <p className="mt-4 text-sm leading-5 text-body">
            Contract lifetime is unavailable right now. Use Refresh to read it from the Stellar network.
          </p>
        )}
      </Card>

      <Card padding="lg">
        <CardHeader
          icon={<History className="h-5 w-5" />}
          title="Recent activity"
          description="Confirmed on-chain actions recorded for this treasury."
          action={
            <Link href="/receipts" className={buttonClasses("tertiary", "sm")}>
              All receipts
            </Link>
          }
        />
        {data.recentActivity.length === 0 ? (
          <EmptyState
            className="mt-6"
            icon={History}
            title="No activity yet"
            description="Deposit funds into your treasury to get started. Every confirmed action produces an on-chain receipt."
            action={
              <Button size="sm" onClick={() => { flow.clear(); setDepositOpen(true); }}>
                <ArrowDownToLine className="h-4 w-4" aria-hidden="true" />
                Deposit {treasury.assetCode}
              </Button>
            }
          />
        ) : (
          <ul className="mt-5 divide-y divide-ink/10">
            {data.recentActivity.map((activity) => (
              <li key={activity.id} className="flex flex-col gap-2 py-4 first:pt-0 last:pb-0 sm:flex-row sm:items-center sm:justify-between">
                <div className="min-w-0">
                  <div className="flex flex-wrap items-center gap-2">
                    <p className="text-base font-semibold leading-6 text-ink">
                      {describeActivityType(activity.type)}
                    </p>
                    <Badge tone={activity.status === "CONFIRMED" ? "positive" : "neutral"} className="px-2 py-0.5 text-xs">
                      {activity.status === "CONFIRMED" ? "Confirmed" : activity.status}
                    </Badge>
                  </div>
                  <p className="mt-0.5 break-all text-sm leading-5 text-body">
                    {activity.amountStroops !== "0"
                      ? `${formatAmount(activity.amountStroops)} ${activity.assetCode} · `
                      : ""}
                    {activity.counterparty && activity.counterparty.startsWith("G")
                      ? shortenAddress(activity.counterparty, 6, 6)
                      : activity.counterparty}
                    {" · "}
                    {formatDateTime(activity.occurredAt)}
                  </p>
                </div>
                <div className="flex shrink-0 flex-wrap items-center gap-4">
                  {activity.receiptId ? (
                    <Link
                      href={`/receipts/${activity.receiptId}`}
                      className="text-sm font-semibold text-ink underline decoration-ink/30 underline-offset-4 hover:decoration-ink"
                    >
                      Receipt
                    </Link>
                  ) : null}
                  <ExplorerLink href={activity.explorerUrl}>{shortenHash(activity.txHash)}</ExplorerLink>
                </div>
              </li>
            ))}
          </ul>
        )}
      </Card>

      <Modal
        open={depositOpen}
        onClose={() => { if (!flow.busy) { setDepositOpen(false); flow.clear(); } }}
        title={`Deposit ${treasury.assetCode}`}
        description="Funds move from your wallet into the treasury contract. You sign the deposit transaction with your wallet."
        footer={
          <>
            <Button
              variant="tertiary"
              onClick={() => { setDepositOpen(false); flow.clear(); }}
              disabled={flow.busy}
            >
              Cancel
            </Button>
            <Button onClick={handleDeposit} loading={flow.busy} disabled={depositAmount.trim().length === 0}>
              Sign & deposit
            </Button>
          </>
        }
      >
        <div className="space-y-4">
          <Field
            label={`Amount (${treasury.assetCode})`}
            htmlFor="deposit-amount"
            hint={
              config.network === "testnet" && treasury.assetCode === "XLM"
                ? "Your wallet needs testnet XLM. Fund it with Friendbot if needed."
                : treasury.assetCode === "XLM"
                  ? "Your wallet pays the deposit amount plus the Stellar network fee."
                  : `Your wallet needs a ${treasury.assetCode} trustline and balance. The deposit amount is transferred to the treasury contract.`
            }
          >
            <Input
              id="deposit-amount"
              inputMode="decimal"
              placeholder="100"
              value={depositAmount}
              onChange={(event) => setDepositAmount(event.target.value)}
              disabled={flow.busy}
              autoFocus
            />
          </Field>
          <ActionFeedback progress={flow.progress} error={flow.error} />
        </div>
      </Modal>

      <Modal
        open={withdrawOpen}
        onClose={() => { if (!flow.busy) { setWithdrawOpen(false); flow.clear(); } }}
        title={`Withdraw ${treasury.assetCode}`}
        description="Only the treasury owner can withdraw. Withdrawals are not subject to payment policy limits, but still require your signature."
        footer={
          <>
            <Button
              variant="tertiary"
              onClick={() => { setWithdrawOpen(false); flow.clear(); }}
              disabled={flow.busy}
            >
              Cancel
            </Button>
            <Button
              onClick={handleWithdraw}
              loading={flow.busy}
              disabled={withdrawAmount.trim().length === 0 || withdrawTo.trim().length === 0}
            >
              Sign & withdraw
            </Button>
          </>
        }
      >
        <div className="space-y-4">
          <Field
            label="Destination address"
            htmlFor="withdraw-to"
            hint="Stellar account (G…) or contract (C…) address. Cannot be the treasury itself."
          >
            <Input
              id="withdraw-to"
              className="font-mono text-sm"
              placeholder="G…"
              value={withdrawTo}
              onChange={(event) => setWithdrawTo(event.target.value)}
              disabled={flow.busy}
              autoFocus
            />
          </Field>
          <Field label={`Amount (${treasury.assetCode})`} htmlFor="withdraw-amount">
            <Input
              id="withdraw-amount"
              inputMode="decimal"
              placeholder="25"
              value={withdrawAmount}
              onChange={(event) => setWithdrawAmount(event.target.value)}
              disabled={flow.busy}
            />
          </Field>
          <ActionFeedback progress={flow.progress} error={flow.error} />
        </div>
      </Modal>
    </div>
  );
}
