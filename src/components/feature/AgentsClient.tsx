"use client";

import {
  Ban,
  Bot,
  KeyRound,
  Pause,
  Pencil,
  Play,
  RefreshCw,
  Terminal,
  UserPlus,
} from "lucide-react";
import Link from "next/link";
import { useState } from "react";
import { ActionFeedback, useActionFlow } from "@/components/feature/ActionFlow";
import { Alert } from "@/components/ui/Alert";
import { Badge } from "@/components/ui/Badge";
import { Button, buttonClasses } from "@/components/ui/Button";
import { Card, CardHeader } from "@/components/ui/Card";
import { CopyButton } from "@/components/ui/CopyButton";
import { EmptyState } from "@/components/ui/EmptyState";
import { Checkbox, Field, Input } from "@/components/ui/Field";
import { ExplorerLink, PageHeader, Stat } from "@/components/ui/Misc";
import { Modal } from "@/components/ui/Modal";
import { apiFetch, errorMessage } from "@/lib/api";
import type {
  AgentDTO,
  AgentsPageData,
  PreparedActionDTO,
} from "@/lib/dto";
import {
  formatAmount,
  formatDateTime,
  formatExactAmount,
  shortenAddress,
} from "@/lib/format";
import { agentStatusTone } from "@/lib/status";

interface AgentsClientProps {
  initial: AgentsPageData;
  address: string;
  hasTreasury: boolean;
  assetCode: string | null;
  appUrl: string;
  explorerBase: string;
}

interface EditFormState {
  name: string;
  perTxLimit: string;
  dailyLimit: string;
  canExecute: boolean;
}

export function AgentsClient({
  initial,
  address,
  hasTreasury,
  assetCode,
  appUrl,
  explorerBase,
}: AgentsClientProps) {
  const [data, setData] = useState<AgentsPageData>(initial);
  const [refreshing, setRefreshing] = useState(false);
  const [refreshError, setRefreshError] = useState<string | null>(null);
  const flow = useActionFlow(address);
  const [activeAgentId, setActiveAgentId] = useState<string | null>(null);

  // Registration form
  const [name, setName] = useState("");
  const [stellarAddress, setStellarAddress] = useState("");
  const [perTxLimit, setPerTxLimit] = useState("");
  const [dailyLimit, setDailyLimit] = useState("");
  const [canExecute, setCanExecute] = useState(true);
  const [registering, setRegistering] = useState(false);
  const [registerError, setRegisterError] = useState<string | null>(null);
  const [newAgent, setNewAgent] = useState<{ agent: AgentDTO; apiKey: string; reason: "registered" | "rotated" } | null>(null);

  // Edit modal
  const [editTarget, setEditTarget] = useState<AgentDTO | null>(null);
  const [editForm, setEditForm] = useState<EditFormState>({
    name: "",
    perTxLimit: "",
    dailyLimit: "",
    canExecute: true,
  });
  const [editSaving, setEditSaving] = useState(false);
  const [editError, setEditError] = useState<string | null>(null);

  // Revoke modal
  const [revokeTarget, setRevokeTarget] = useState<AgentDTO | null>(null);
  const [revoking, setRevoking] = useState(false);
  const [revokeError, setRevokeError] = useState<string | null>(null);

  // Rotate-key modal
  const [rotateTarget, setRotateTarget] = useState<AgentDTO | null>(null);
  const [rotating, setRotating] = useState(false);
  const [rotateError, setRotateError] = useState<string | null>(null);

  const unit = assetCode ?? "USDC";

  async function refresh() {
    setRefreshing(true);
    setRefreshError(null);
    try {
      const fresh = await apiFetch<AgentsPageData>("/api/agents");
      setData(fresh);
    } catch (error) {
      setRefreshError(errorMessage(error));
    } finally {
      setRefreshing(false);
    }
  }

  async function handleRegister() {
    setRegisterError(null);
    setRegistering(true);
    try {
      const response = await apiFetch<{ agent: AgentDTO; apiKey: string }>("/api/agents", {
        method: "POST",
        body: {
          name: name.trim(),
          stellarAddress: stellarAddress.trim(),
          perTxLimit: perTxLimit.trim(),
          dailyLimit: dailyLimit.trim(),
          canExecute,
        },
      });
      setNewAgent({ ...response, reason: "registered" });
      setName("");
      setStellarAddress("");
      setPerTxLimit("");
      setDailyLimit("");
      setCanExecute(true);
      await refresh();
    } catch (error) {
      setRegisterError(errorMessage(error));
    } finally {
      setRegistering(false);
    }
  }

  async function handleStateChange(agent: AgentDTO, mode: "activate" | "pause") {
    flow.clear();
    setActiveAgentId(agent.id);
    try {
      const response = await apiFetch<{ action: PreparedActionDTO; agent: AgentDTO }>(
        `/api/agents/${agent.id}/${mode}`,
        { method: "POST" },
      );
      const result = await flow.run(response.action);
      if (result?.status === "CONFIRMED") {
        flow.succeed(
          mode === "activate"
            ? `Agent ${agent.name} is active on-chain. Its API key now works within the mandate.`
            : `Agent ${agent.name} is paused on-chain. Its API key is blocked until you resume it.`,
        );
      }
    } catch (error) {
      flow.fail(errorMessage(error));
    } finally {
      setActiveAgentId(null);
      await refresh();
    }
  }

  function openEdit(agent: AgentDTO) {
    setEditTarget(agent);
    setEditForm({
      name: agent.name,
      perTxLimit: formatExactAmount(agent.perTxLimitStroops),
      dailyLimit: formatExactAmount(agent.dailyLimitStroops),
      canExecute: agent.canExecute,
    });
    setEditError(null);
  }

  async function handleEditSave() {
    if (!editTarget) return;
    const target = editTarget;
    setEditError(null);
    setEditSaving(true);
    try {
      const response = await apiFetch<{ action: PreparedActionDTO | null; agent: AgentDTO }>(
        `/api/agents/${target.id}/update`,
        {
          method: "POST",
          body: {
            name: editForm.name.trim(),
            perTxLimit: editForm.perTxLimit.trim(),
            dailyLimit: editForm.dailyLimit.trim(),
            canExecute: editForm.canExecute,
          },
        },
      );
      setEditTarget(null);
      if (!response.action) {
        flow.clear();
        flow.succeed("Saved. This agent is not on-chain yet — the new mandate applies when you activate it.");
        await refresh();
        return;
      }
      flow.clear();
      setActiveAgentId(target.id);
      try {
        const result = await flow.run(response.action);
        if (result?.status === "CONFIRMED") {
          flow.succeed(`Agent ${editForm.name.trim()} updated on-chain.`);
        }
      } finally {
        setActiveAgentId(null);
        await refresh();
      }
    } catch (error) {
      setEditError(errorMessage(error));
    } finally {
      setEditSaving(false);
    }
  }

  async function handleRevoke() {
    if (!revokeTarget) return;
    const target = revokeTarget;
    setRevokeError(null);
    setRevoking(true);
    try {
      const action = await apiFetch<PreparedActionDTO>(`/api/agents/${target.id}/revoke`, {
        method: "POST",
      });
      setRevokeTarget(null);
      flow.clear();
      setActiveAgentId(target.id);
      try {
        const result = await flow.run(action);
        if (result?.status === "CONFIRMED") {
          flow.succeed(`Agent ${target.name} revoked on-chain. Its API key stops working immediately.`);
        }
      } finally {
        setActiveAgentId(null);
        await refresh();
      }
    } catch (error) {
      setRevokeError(errorMessage(error));
    } finally {
      setRevoking(false);
    }
  }

  async function handleRotateKey() {
    if (!rotateTarget) return;
    const target = rotateTarget;
    setRotateError(null);
    setRotating(true);
    try {
      const response = await apiFetch<{ agent: AgentDTO; apiKey: string }>(
        `/api/agents/${target.id}/rotate-key`,
        { method: "POST" },
      );
      setRotateTarget(null);
      setNewAgent({ ...response, reason: "rotated" });
      await refresh();
    } catch (error) {
      setRotateError(errorMessage(error));
    } finally {
      setRotating(false);
    }
  }

  const agents = data.agents;
  const busy = flow.busy || revoking || rotating;

  return (
    <div className="space-y-6">
      <PageHeader
        eyebrow="Agent Integration"
        title="Give agents a mandate, not your keys"
        description="Register an agent's Stellar account, activate its on-chain mandate, and hand it an API key. Agents can propose and execute payments within their limits — everything else waits for you or is rejected by the contract."
        actions={
          <Button variant="tertiary" size="sm" onClick={refresh} loading={refreshing}>
            {!refreshing ? <RefreshCw className="h-4 w-4" aria-hidden="true" /> : null}
            Refresh
          </Button>
        }
      />

      {refreshError ? (
        <Alert tone="error" title="Could not refresh agents">
          {refreshError}
        </Alert>
      ) : null}
      {data.chainError ? (
        <Alert tone="warning" title="Some on-chain mandates could not be read">
          {data.chainError}
        </Alert>
      ) : null}
      <ActionFeedback progress={flow.progress} error={flow.error} />

      {newAgent ? (
        <Card tone="dark" padding="lg">
          <div className="flex items-start gap-3">
            <span className="flex h-11 w-11 shrink-0 items-center justify-center rounded-full bg-primary text-ink" aria-hidden="true">
              <KeyRound className="h-5 w-5" />
            </span>
            <div className="min-w-0 flex-1">
              <h2 className="font-display text-xl font-semibold leading-7 tracking-[-0.01em] text-primary">
                {newAgent.reason === "rotated"
                  ? `New API key for ${newAgent.agent.name}`
                  : `Save the API key for ${newAgent.agent.name}`}
              </h2>
              <p className="mt-1.5 text-sm leading-5 text-canvas-soft/85">
                {newAgent.reason === "rotated"
                  ? "The previous key stopped working immediately. This is the only time the new key is shown — Kendali stores only a SHA-256 hash and cannot recover it."
                  : "This is the only time the full key is shown. Kendali stores only a SHA-256 hash and cannot recover it. If you lose it, rotate or revoke this agent."}
              </p>
              <div className="mt-4 flex items-center gap-2 rounded-md bg-canvas p-2">
                <code className="min-w-0 flex-1 break-all px-2 font-mono text-xs text-ink">{newAgent.apiKey}</code>
                <CopyButton value={newAgent.apiKey} label="Copy agent API key" />
              </div>
              <div className="mt-4 flex flex-wrap items-center gap-3">
                <Badge tone="warning">Status: {newAgent.agent.status}</Badge>
                <p className="text-sm leading-5 text-canvas-soft/85">
                  {newAgent.agent.status === "PENDING"
                    ? "Activate this agent on-chain below before its key can be used."
                    : "Update the key in your agent's backend before its next request."}
                </p>
              </div>
              <div className="mt-4">
                <Button variant="primary" size="sm" onClick={() => setNewAgent(null)}>
                  I have saved this key
                </Button>
              </div>
            </div>
          </div>
        </Card>
      ) : null}

      {!hasTreasury ? (
        <Card padding="lg">
          <EmptyState
            icon={Bot}
            title="No treasury yet"
            description="Agents operate on your treasury contract and its policy. Deploy your treasury first, then register agents here."
            action={
              <Link href="/treasury" className={buttonClasses("primary", "md")}>
                Go to Treasury
              </Link>
            }
          />
        </Card>
      ) : (
        <>
          <Card padding="lg">
            <CardHeader
              icon={<UserPlus className="h-5 w-5" />}
              title="Register an agent"
              description="The agent must have its own Stellar account (G…). You provide the public address only — Kendali never asks for or stores agent secret keys."
            />
            <div className="mt-6 space-y-4">
              <div className="grid gap-4 sm:grid-cols-2">
                <Field label="Agent name" htmlFor="agent-name" hint="Shown in payment proposals and history.">
                  <Input
                    id="agent-name"
                    placeholder="Treasury Ops Bot"
                    value={name}
                    onChange={(event) => setName(event.target.value)}
                    disabled={registering}
                    maxLength={60}
                  />
                </Field>
                <Field
                  label="Agent Stellar address"
                  htmlFor="agent-address"
                  hint="The agent's own Stellar account (G…). It signs its executions with this account."
                >
                  <Input
                    id="agent-address"
                    className="font-mono text-sm"
                    placeholder="G…"
                    value={stellarAddress}
                    onChange={(event) => setStellarAddress(event.target.value)}
                    disabled={registering}
                  />
                </Field>
                <Field
                  label={`Per-transaction limit (${unit})`}
                  htmlFor="agent-per-tx"
                  hint="Maximum amount the agent can pay in one transaction."
                >
                  <Input
                    id="agent-per-tx"
                    inputMode="decimal"
                    placeholder="10"
                    value={perTxLimit}
                    onChange={(event) => setPerTxLimit(event.target.value)}
                    disabled={registering}
                  />
                </Field>
                <Field
                  label={`Daily limit (${unit})`}
                  htmlFor="agent-daily"
                  hint="Maximum the agent can spend per UTC day. Must be at least the per-transaction limit."
                >
                  <Input
                    id="agent-daily"
                    inputMode="decimal"
                    placeholder="50"
                    value={dailyLimit}
                    onChange={(event) => setDailyLimit(event.target.value)}
                    disabled={registering}
                  />
                </Field>
              </div>
              <Checkbox
                id="agent-can-execute"
                label="Allow this agent to execute payments"
                hint="When disabled, the agent can propose payments but cannot execute them on-chain."
                checked={canExecute}
                onChange={(event) => setCanExecute(event.target.checked)}
                disabled={registering}
              />
              {registerError ? (
                <Alert tone="error" title="Could not register agent">
                  {registerError}
                </Alert>
              ) : null}
              <div className="flex flex-col gap-3 border-t border-ink/10 pt-5 sm:flex-row sm:items-center sm:justify-between">
                <p className="text-sm leading-5 text-body">
                  Registering creates a PENDING agent and returns its API key once. The key only works after you
                  activate the agent on-chain and the transaction confirms.
                </p>
                <Button
                  onClick={handleRegister}
                  loading={registering}
                  disabled={
                    name.trim().length === 0 ||
                    stellarAddress.trim().length === 0 ||
                    perTxLimit.trim().length === 0 ||
                    dailyLimit.trim().length === 0
                  }
                  className="shrink-0"
                >
                  Register agent & create key
                </Button>
              </div>
            </div>
          </Card>

          <Card padding="lg">
            <CardHeader
              icon={<Bot className="h-5 w-5" />}
              title="Registered agents"
              description="Database status is updated only when the on-chain transaction confirms. Limits and activation are enforced by the treasury contract."
            />
            {agents.length === 0 ? (
              <EmptyState
                className="mt-6"
                icon={Bot}
                title="No agents yet"
                description="Register an agent above to create its API key. Then activate it on-chain so it can propose and execute payments within its mandate."
              />
            ) : (
              <ul className="mt-5 space-y-4">
                {agents.map((agent) => {
                  const onchain = agent.onchain;
                  const agentBusy = flow.busy && activeAgentId === agent.id;
                  const canActivate = agent.status === "PENDING" || agent.status === "PAUSED";
                  const canPause = agent.status === "ACTIVE";
                  const canModify = agent.status !== "REVOKED";
                  return (
                    <li key={agent.id} className="rounded-xl border border-ink/10 p-5">
                      <div className="flex flex-col gap-4 lg:flex-row lg:items-start lg:justify-between">
                        <div className="min-w-0 flex-1 space-y-3">
                          <div className="flex flex-wrap items-center gap-2">
                            <h3 className="font-display text-xl font-semibold leading-7 tracking-[-0.01em] text-ink">
                              {agent.name}
                            </h3>
                            <Badge tone={agentStatusTone(agent.status)}>{agent.status}</Badge>
                            {agent.status !== "PENDING" && agent.status !== "REVOKED" ? (
                              <Badge tone={onchain?.active ? "positive" : "warning"}>
                                {onchain ? (onchain.active ? "Active on-chain" : "Inactive on-chain") : "No on-chain mandate"}
                              </Badge>
                            ) : null}
                            <Badge tone={agent.canExecute ? "outline" : "neutral"}>
                              {agent.canExecute ? "Can execute" : "Propose only"}
                            </Badge>
                          </div>
                          <div className="flex flex-wrap items-center gap-2 text-sm leading-5 text-body">
                            <span className="font-mono text-xs text-ink" title={agent.stellarAddress}>
                              {shortenAddress(agent.stellarAddress, 8, 8)}
                            </span>
                            <CopyButton value={agent.stellarAddress} label="Copy agent address" className="h-7 w-7" />
                            <a
                              href={`${explorerBase}/account/${agent.stellarAddress}`}
                              target="_blank"
                              rel="noopener noreferrer"
                              className="text-sm font-semibold text-ink underline decoration-ink/30 underline-offset-4 hover:decoration-ink"
                            >
                              Account on Explorer
                            </a>
                          </div>
                          <div className="grid grid-cols-2 gap-x-4 gap-y-4 sm:grid-cols-4">
                            <Stat
                              label="Per-tx limit"
                              value={`${formatAmount(agent.perTxLimitStroops)} ${unit}`}
                              hint={
                                onchain && onchain.perTxLimitStroops !== agent.perTxLimitStroops
                                  ? `On-chain: ${formatAmount(onchain.perTxLimitStroops)}`
                                  : undefined
                              }
                            />
                            <Stat
                              label="Daily limit"
                              value={`${formatAmount(agent.dailyLimitStroops)} ${unit}`}
                              hint={
                                onchain && onchain.dailyLimitStroops !== agent.dailyLimitStroops
                                  ? `On-chain: ${formatAmount(onchain.dailyLimitStroops)}`
                                  : undefined
                              }
                            />
                            <Stat
                              label="Spent today"
                              value={onchain ? `${formatAmount(onchain.spentTodayStroops)} ${unit}` : "—"}
                              hint={onchain ? "UTC day, on-chain" : "Read from chain when active"}
                            />
                            <Stat
                              label="Last API use"
                              value={agent.lastUsedAt ? formatDateTime(agent.lastUsedAt) : "Never"}
                            />
                          </div>
                          <p className="text-xs leading-4 text-body">
                            Registered {formatDateTime(agent.createdAt)}
                            {agent.activatedAt ? ` · Activated ${formatDateTime(agent.activatedAt)}` : ""}
                            {agent.revokedAt ? ` · Revoked ${formatDateTime(agent.revokedAt)}` : ""}
                          </p>
                          {agent.explorerUrl ? (
                            <div>
                              <ExplorerLink href={agent.explorerUrl}>Latest mandate transaction</ExplorerLink>
                            </div>
                          ) : null}
                        </div>

                        {canModify ? (
                          <div className="flex shrink-0 flex-wrap gap-2 lg:flex-col">
                            {canActivate ? (
                              <Button
                                size="sm"
                                onClick={() => handleStateChange(agent, "activate")}
                                loading={agentBusy}
                                disabled={busy}
                              >
                                {!agentBusy ? <Play className="h-4 w-4" aria-hidden="true" /> : null}
                                {agent.status === "PAUSED" ? "Resume on-chain" : "Activate on-chain"}
                              </Button>
                            ) : null}
                            {canPause ? (
                              <Button
                                variant="secondary"
                                size="sm"
                                onClick={() => handleStateChange(agent, "pause")}
                                loading={agentBusy}
                                disabled={busy}
                              >
                                {!agentBusy ? <Pause className="h-4 w-4" aria-hidden="true" /> : null}
                                Pause on-chain
                              </Button>
                            ) : null}
                            <Button
                              variant="tertiary"
                              size="sm"
                              onClick={() => openEdit(agent)}
                              disabled={busy}
                            >
                              <Pencil className="h-4 w-4" aria-hidden="true" />
                              Edit mandate
                            </Button>
                            <Button
                              variant="tertiary"
                              size="sm"
                              onClick={() => { setRotateTarget(agent); setRotateError(null); }}
                              disabled={busy}
                            >
                              <KeyRound className="h-4 w-4" aria-hidden="true" />
                              Rotate API key
                            </Button>
                            <Button
                              variant="tertiary"
                              size="sm"
                              onClick={() => { setRevokeTarget(agent); setRevokeError(null); }}
                              disabled={busy}
                            >
                              <Ban className="h-4 w-4" aria-hidden="true" />
                              Revoke
                            </Button>
                          </div>
                        ) : (
                          <p className="max-w-[220px] text-sm leading-5 text-body">
                            Revoked agents cannot be reactivated. Register a new agent account to restore automation.
                          </p>
                        )}
                      </div>
                    </li>
                  );
                })}
              </ul>
            )}
          </Card>

          <Card padding="lg">
            <CardHeader
              icon={<Terminal className="h-5 w-5" />}
              title="Agent API"
              description="Your agent's backend uses the API key with bearer authentication. Agents sign prepared transactions with their own Stellar account; Kendali never holds agent secret keys."
            />
            <div className="mt-5 space-y-5">
              <div className="rounded-lg bg-canvas-soft p-4 text-sm leading-5 text-body">
                <p>
                  <span className="font-semibold text-ink">Authentication:</span>{" "}
                  <code className="font-mono text-xs text-ink">Authorization: Bearer kd_…</code>. Only agents with
                  status ACTIVE are accepted. Requests are rate limited per agent.
                </p>
                <ul className="mt-3 list-disc space-y-1 pl-5">
                  <li>Agents can pay only below your approval threshold, within their per-transaction and daily limits, when can-execute is enabled and the treasury policy allows the payment.</li>
                  <li>Payments at or above the threshold, or outside the agent mandate, become proposals that wait for your approval.</li>
                  <li>Agents cannot allocate treasury funds, withdraw, pause the treasury or change the policy — those are owner-only on-chain operations.</li>
                  <li>If the agent account has no XLM for network fees, fund it first; otherwise submission fails at the Stellar network.</li>
                </ul>
              </div>

              <ol className="space-y-3 text-sm leading-5">
                {[
                  ["GET", "/api/agent/me", "Agent profile, treasury, on-chain policy and current mandate."],
                  ["POST", "/api/agent/payments", "Propose a payment: { recipient, amount, description, invoiceReference?, idempotencyKey? }. Returns { payment, idempotent }."],
                  ["GET", "/api/agent/payments/:id", "Check one of the agent's payment proposals."],
                  ["POST", "/api/agent/payments/:id/execute", "Prepare the on-chain pay transaction for an APPROVED proposal. Returns a prepared action with xdr, hash, actionId and networkPassphrase."],
                  ["POST", "/api/agent/actions/:id/submit", "Submit { signedXdr } after signing the prepared xdr with the agent's Stellar account."],
                  ["GET", "/api/agent/actions/:id", "Poll the action until it is CONFIRMED or FAILED."],
                ].map(([method, path, description]) => (
                  <li key={`${method}-${path}`} className="flex flex-col gap-1 sm:flex-row sm:items-start sm:gap-3">
                    <span className="flex shrink-0 items-center gap-2">
                      <Badge tone={method === "GET" ? "neutral" : "dark"} className="px-2 py-0.5 font-mono text-xs">
                        {method}
                      </Badge>
                      <code className="font-mono text-xs text-ink">{path}</code>
                    </span>
                    <span className="text-body">{description}</span>
                  </li>
                ))}
              </ol>

              <div>
                <div className="mb-2 flex items-center justify-between gap-3">
                  <p className="text-sm font-semibold text-ink">Example: propose and execute within the mandate</p>
                  <CopyButton
                    value={`API_KEY="kd_your_agent_key"\nBASE="${appUrl}"\n\n# 1. Propose a payment (idempotent)\ncurl -s -X POST "$BASE/api/agent/payments" \\\n  -H "Authorization: Bearer $API_KEY" \\\n  -H "Content-Type: application/json" \\\n  -d '{"recipient":"G_RECIPIENT","amount":"10","description":"API usage fee","idempotencyKey":"inv-1042"}'\n\n# 2. Prepare execution for an APPROVED proposal\ncurl -s -X POST "$BASE/api/agent/payments/PAYMENT_ID/execute" \\\n  -H "Authorization: Bearer $API_KEY"\n\n# 3. Sign the returned xdr with the agent's Stellar account, then submit\ncurl -s -X POST "$BASE/api/agent/actions/ACTION_ID/submit" \\\n  -H "Authorization: Bearer $API_KEY" \\\n  -H "Content-Type: application/json" \\\n  -d '{"signedXdr":"SIGNED_XDR"}'`}
                    label="Copy agent API example"
                  />
                </div>
                <pre className="code-block">{`API_KEY="kd_your_agent_key"
BASE="${appUrl}"

# 1. Propose a payment (idempotent)
curl -s -X POST "$BASE/api/agent/payments" \\
  -H "Authorization: Bearer $API_KEY" \\
  -H "Content-Type: application/json" \\
  -d '{"recipient":"G_RECIPIENT","amount":"10","description":"API usage fee","idempotencyKey":"inv-1042"}'

# 2. Prepare execution for an APPROVED proposal
curl -s -X POST "$BASE/api/agent/payments/PAYMENT_ID/execute" \\
  -H "Authorization: Bearer $API_KEY"

# 3. Sign the returned xdr with the agent's Stellar account, then submit
curl -s -X POST "$BASE/api/agent/actions/ACTION_ID/submit" \\
  -H "Authorization: Bearer $API_KEY" \\
  -H "Content-Type: application/json" \\
  -d '{"signedXdr":"SIGNED_XDR"}'`}</pre>
              </div>
            </div>
          </Card>
        </>
      )}

      <Modal
        open={editTarget !== null}
        onClose={() => { if (!editSaving && !flow.busy) setEditTarget(null); }}
        title={`Edit mandate · ${editTarget?.name ?? ""}`}
        description={
          editTarget?.status === "PENDING"
            ? "This agent is not on-chain yet. Changes are saved immediately and will be applied when you activate it."
            : "Saving prepares an on-chain transaction you sign with your wallet. The new limits apply once it confirms."
        }
        footer={
          <>
            <Button
              variant="tertiary"
              onClick={() => setEditTarget(null)}
              disabled={editSaving || flow.busy}
            >
              Cancel
            </Button>
            <Button
              onClick={handleEditSave}
              loading={editSaving}
              disabled={
                flow.busy ||
                editForm.name.trim().length === 0 ||
                editForm.perTxLimit.trim().length === 0 ||
                editForm.dailyLimit.trim().length === 0
              }
            >
              {editTarget?.status === "PENDING" ? "Save changes" : "Sign & update on-chain"}
            </Button>
          </>
        }
      >
        <div className="space-y-4">
          <Field label="Agent name" htmlFor="edit-agent-name">
            <Input
              id="edit-agent-name"
              value={editForm.name}
              onChange={(event) => setEditForm((form) => ({ ...form, name: event.target.value }))}
              disabled={editSaving}
              maxLength={60}
            />
          </Field>
          <div className="grid gap-4 sm:grid-cols-2">
            <Field label={`Per-transaction limit (${unit})`} htmlFor="edit-agent-per-tx">
              <Input
                id="edit-agent-per-tx"
                inputMode="decimal"
                value={editForm.perTxLimit}
                onChange={(event) => setEditForm((form) => ({ ...form, perTxLimit: event.target.value }))}
                disabled={editSaving}
              />
            </Field>
            <Field label={`Daily limit (${unit})`} htmlFor="edit-agent-daily">
              <Input
                id="edit-agent-daily"
                inputMode="decimal"
                value={editForm.dailyLimit}
                onChange={(event) => setEditForm((form) => ({ ...form, dailyLimit: event.target.value }))}
                disabled={editSaving}
              />
            </Field>
          </div>
          <Checkbox
            id="edit-agent-can-execute"
            label="Allow this agent to execute payments"
            hint="When disabled, the agent can propose payments but cannot execute them on-chain."
            checked={editForm.canExecute}
            onChange={(event) => setEditForm((form) => ({ ...form, canExecute: event.target.checked }))}
            disabled={editSaving}
          />
          {editError ? (
            <Alert tone="error" title="Could not update agent">
              {editError}
            </Alert>
          ) : null}
        </div>
      </Modal>

      <Modal
        open={rotateTarget !== null}
        onClose={() => { if (!rotating) setRotateTarget(null); }}
        title={`Rotate API key for ${rotateTarget?.name ?? "agent"}?`}
        description="A new API key is issued immediately and the previous key stops working at once. Your agent's backend must be updated with the new key before its next request."
        footer={
          <>
            <Button variant="tertiary" onClick={() => setRotateTarget(null)} disabled={rotating}>
              Cancel
            </Button>
            <Button onClick={handleRotateKey} loading={rotating}>
              Rotate key
            </Button>
          </>
        }
      >
        {rotateError ? (
          <Alert tone="error" title="Could not rotate API key">
            {rotateError}
          </Alert>
        ) : (
          <p className="text-sm leading-5 text-body">
            Rotating does not change the agent&apos;s on-chain mandate or status. The new key is shown once and
            stored only as a hash.
          </p>
        )}
      </Modal>

      <Modal
        open={revokeTarget !== null}
        onClose={() => { if (!revoking) setRevokeTarget(null); }}
        title={`Revoke ${revokeTarget?.name ?? "agent"}?`}
        description="Revoking removes the agent's mandate on-chain and cannot be undone. The agent's API key stops working immediately and it can no longer propose or execute payments."
        footer={
          <>
            <Button variant="tertiary" onClick={() => setRevokeTarget(null)} disabled={revoking}>
              Cancel
            </Button>
            <Button variant="danger" onClick={handleRevoke} loading={revoking}>
              Sign & revoke on-chain
            </Button>
          </>
        }
      >
        {revokeError ? (
          <Alert tone="error" title="Could not revoke agent">
            {revokeError}
          </Alert>
        ) : (
          <p className="text-sm leading-5 text-body">
            You will be asked to sign the revocation transaction with your owner wallet. To automate again later, register
            a new agent with a different Stellar account.
          </p>
        )}
      </Modal>
    </div>
  );
}
