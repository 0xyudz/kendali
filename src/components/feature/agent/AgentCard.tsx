"use client";

import { Ban, KeyRound, Pause, Pencil, Play } from "lucide-react";
import { Badge } from "@/components/ui/Badge";
import { Button } from "@/components/ui/Button";
import { CopyButton } from "@/components/ui/CopyButton";
import { ExplorerLink, Stat } from "@/components/ui/Misc";
import type { AgentDTO } from "@/lib/dto";
import { formatAmount, formatDateTime, shortenAddress } from "@/lib/format";
import { agentStatusTone } from "@/lib/status";

interface AgentCardProps {
  agent: AgentDTO;
  unit: string;
  explorerBase: string;
  /** True while any wallet action on the page is running. */
  busy: boolean;
  /** True while this specific agent's wallet action is running. */
  agentBusy: boolean;
  onStateChange: (agent: AgentDTO, mode: "activate" | "pause") => void;
  onEdit: (agent: AgentDTO) => void;
  onRotateKey: (agent: AgentDTO) => void;
  onRevoke: (agent: AgentDTO) => void;
}

/**
 * One registered agent: its on-chain mandate, limits and the owner actions
 * available for its current status.
 */
export function AgentCard({
  agent,
  unit,
  explorerBase,
  busy,
  agentBusy,
  onStateChange,
  onEdit,
  onRotateKey,
  onRevoke,
}: AgentCardProps) {
  const onchain = agent.onchain;
  const canActivate = agent.status === "PENDING" || agent.status === "PAUSED";
  const canPause = agent.status === "ACTIVE";
  const canModify = agent.status !== "REVOKED";

  return (
    <li className="rounded-xl border border-ink/10 p-5">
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
              className="link-inline"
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
                onClick={() => onStateChange(agent, "activate")}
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
                onClick={() => onStateChange(agent, "pause")}
                loading={agentBusy}
                disabled={busy}
              >
                {!agentBusy ? <Pause className="h-4 w-4" aria-hidden="true" /> : null}
                Pause on-chain
              </Button>
            ) : null}
            <Button variant="tertiary" size="sm" onClick={() => onEdit(agent)} disabled={busy}>
              <Pencil className="h-4 w-4" aria-hidden="true" />
              Edit mandate
            </Button>
            <Button variant="tertiary" size="sm" onClick={() => onRotateKey(agent)} disabled={busy}>
              <KeyRound className="h-4 w-4" aria-hidden="true" />
              Rotate API key
            </Button>
            <Button variant="tertiary" size="sm" onClick={() => onRevoke(agent)} disabled={busy}>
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
}
