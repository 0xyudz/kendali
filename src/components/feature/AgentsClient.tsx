"use client";

import { Bot, RefreshCw } from "lucide-react";
import Link from "next/link";
import { useState } from "react";
import { ActionFeedback, useActionFlow } from "@/components/feature/ActionFlow";
import { AgentApiCard } from "@/components/feature/agent/AgentApiCard";
import { AgentCard } from "@/components/feature/agent/AgentCard";
import { EditMandateModal, RevokeAgentModal, RotateAgentKeyModal } from "@/components/feature/agent/AgentModals";
import { NewAgentKeyCard, type NewAgentKey } from "@/components/feature/agent/NewAgentKeyCard";
import { RegisterAgentCard } from "@/components/feature/agent/RegisterAgentCard";
import { Alert } from "@/components/ui/Alert";
import { Button, buttonClasses } from "@/components/ui/Button";
import { Card, CardHeader } from "@/components/ui/Card";
import { EmptyState } from "@/components/ui/EmptyState";
import { PageHeader } from "@/components/ui/Misc";
import { apiFetch, errorMessage } from "@/lib/api";
import type { AgentDTO, AgentsPageData, PreparedActionDTO } from "@/lib/dto";

interface AgentsClientProps {
  initial: AgentsPageData;
  address: string;
  hasTreasury: boolean;
  assetCode: string | null;
  appUrl: string;
  explorerBase: string;
}

/**
 * Agent integration page shell: loads the agents, owns the shared wallet flow
 * and which dialog is open. The registration form, the key banner, the agent
 * rows and the dialogs live in `components/feature/agent/`.
 */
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
  const [activeAgentId, setActiveAgentId] = useState<string | null>(null);
  const [newAgent, setNewAgent] = useState<NewAgentKey | null>(null);
  const [editTarget, setEditTarget] = useState<AgentDTO | null>(null);
  const [rotateTarget, setRotateTarget] = useState<AgentDTO | null>(null);
  const [revokeTarget, setRevokeTarget] = useState<AgentDTO | null>(null);
  const [dialogBusy, setDialogBusy] = useState(false);
  const flow = useActionFlow(address);

  const unit = assetCode ?? "USDC";
  const busy = flow.busy || dialogBusy;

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

  /** Runs a prepared mandate transaction through the wallet and reports it. */
  async function runAction(agent: AgentDTO, action: PreparedActionDTO, successMessage: string) {
    flow.clear();
    setActiveAgentId(agent.id);
    try {
      const result = await flow.run(action);
      if (result?.status === "CONFIRMED") flow.succeed(successMessage);
    } catch (error) {
      flow.fail(errorMessage(error));
    } finally {
      setActiveAgentId(null);
      await refresh();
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

  const agents = data.agents;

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

      {newAgent ? <NewAgentKeyCard newAgent={newAgent} onDismiss={() => setNewAgent(null)} /> : null}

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
          <RegisterAgentCard unit={unit} onRegistered={setNewAgent} onRefresh={refresh} />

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
                    onEdit={setEditTarget}
                    onRotateKey={setRotateTarget}
                    onRevoke={setRevokeTarget}
                  />
                ))}
              </ul>
            )}
          </Card>

          <AgentApiCard appUrl={appUrl} />
        </>
      )}

      {editTarget ? (
        <EditMandateModal
          target={editTarget}
          unit={unit}
          flow={flow}
          runAction={runAction}
          onClose={() => setEditTarget(null)}
          onRefresh={refresh}
        />
      ) : null}

      {rotateTarget ? (
        <RotateAgentKeyModal
          target={rotateTarget}
          onClose={() => setRotateTarget(null)}
          onBusyChange={setDialogBusy}
          onKeyRotated={setNewAgent}
          onRefresh={refresh}
        />
      ) : null}

      {revokeTarget ? (
        <RevokeAgentModal
          target={revokeTarget}
          runAction={runAction}
          onClose={() => setRevokeTarget(null)}
          onBusyChange={setDialogBusy}
        />
      ) : null}
    </div>
  );
}
