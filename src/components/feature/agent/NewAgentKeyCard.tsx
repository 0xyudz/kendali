"use client";

import { KeyRound } from "lucide-react";
import { Badge } from "@/components/ui/Badge";
import { Button } from "@/components/ui/Button";
import { Card } from "@/components/ui/Card";
import { CopyButton } from "@/components/ui/CopyButton";
import type { AgentDTO } from "@/lib/dto";

export interface NewAgentKey {
  agent: AgentDTO;
  apiKey: string;
  reason: "registered" | "rotated";
}

interface NewAgentKeyCardProps {
  newAgent: NewAgentKey;
  /** Clears the key from the page once the owner confirms it is stored. */
  onDismiss: () => void;
}

/**
 * One-time display of a freshly issued agent API key. Kendali stores only a
 * SHA-256 hash, so this is the single chance to copy the key.
 */
export function NewAgentKeyCard({ newAgent, onDismiss }: NewAgentKeyCardProps) {
  return (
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
            <Button variant="primary" size="sm" onClick={onDismiss}>
              I have saved this key
            </Button>
          </div>
        </div>
      </div>
    </Card>
  );
}
