"use client";

import { Bot, KeyRound, RefreshCw, UserPlus } from "lucide-react";
import Link from "next/link";
import { useState } from "react";
import { ActionFeedback, useActionFlow } from "@/components/feature/ActionFlow";
import { AgentApiCard } from "@/components/feature/agent/AgentApiCard";
import { AgentCard } from "@/components/feature/agent/AgentCard";
import { AgentMandateFields } from "@/components/feature/agent/AgentMandateFields";
import { Alert } from "@/components/ui/Alert";
import { Badge } from "@/components/ui/Badge";
import { Button, buttonClasses } from "@/components/ui/Button";
import { Card, CardHeader } from "@/components/ui/Card";
import { CopyButton } from "@/components/ui/CopyButton";
import { EmptyState } from "@/components/ui/EmptyState";
import { PageHeader } from "@/components/ui/Misc";
import { Modal } from "@/components/ui/Modal";
import { apiFetch, errorMessage } from "@/lib/api";
import type { AgentDTO, AgentsPageData, PreparedActionDTO } from "@/lib/dto";
import { formatExactAmount } from "@/lib/format";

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
              <AgentMandateFields
                idPrefix="agent"
                unit={unit}
                disabled={registering}
                values={{ name, perTxLimit, dailyLimit, canExecute }}
                onChange={(patch) => {
                  if (patch.name !== undefined) setName(patch.name);
                  if (patch.perTxLimit !== undefined) setPerTxLimit(patch.perTxLimit);
                  if (patch.dailyLimit !== undefined) setDailyLimit(patch.dailyLimit);
                  if (patch.canExecute !== undefined) setCanExecute(patch.canExecute);
                }}
                addressField={{ value: stellarAddress, onChange: setStellarAddress }}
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
                {agents.map((agent) => (
                  <AgentCard
                    key={agent.id}
                    agent={agent}
                    unit={unit}
                    explorerBase={explorerBase}
                    busy={busy}
                    agentBusy={flow.busy && activeAgentId === agent.id}
                    onStateChange={handleStateChange}
                    onEdit={openEdit}
                    onRotateKey={(target) => {
                      setRotateTarget(target);
                      setRotateError(null);
                    }}
                    onRevoke={(target) => {
                      setRevokeTarget(target);
                      setRevokeError(null);
                    }}
                  />
                ))}
              </ul>
            )}
          </Card>

          <AgentApiCard appUrl={appUrl} />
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
          <AgentMandateFields
            idPrefix="edit-agent"
            unit={unit}
            disabled={editSaving}
            nameField="compact"
            values={editForm}
            onChange={(patch) => setEditForm((form) => ({ ...form, ...patch }))}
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
