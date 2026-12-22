"use client";

import { UserPlus } from "lucide-react";
import { useState } from "react";
import { AgentMandateFields } from "@/components/feature/agent/AgentMandateFields";
import type { NewAgentKey } from "@/components/feature/agent/NewAgentKeyCard";
import { Alert } from "@/components/ui/Alert";
import { Button } from "@/components/ui/Button";
import { Card, CardHeader } from "@/components/ui/Card";
import { apiFetch, errorMessage } from "@/lib/api";
import type { AgentDTO } from "@/lib/dto";

interface RegisterAgentCardProps {
  unit: string;
  /** Receives the one-time API key so the page can show it above the list. */
  onRegistered: (newAgent: NewAgentKey) => void;
  /** Reloads the agent list after a successful registration. */
  onRefresh: () => Promise<void>;
}

/**
 * Registration form: creates a PENDING agent and returns its API key once. The
 * key only works after the agent is activated on-chain.
 */
export function RegisterAgentCard({ unit, onRegistered, onRefresh }: RegisterAgentCardProps) {
  const [name, setName] = useState("");
  const [stellarAddress, setStellarAddress] = useState("");
  const [perTxLimit, setPerTxLimit] = useState("");
  const [dailyLimit, setDailyLimit] = useState("");
  const [canExecute, setCanExecute] = useState(true);
  const [registering, setRegistering] = useState(false);
  const [registerError, setRegisterError] = useState<string | null>(null);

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
      onRegistered({ ...response, reason: "registered" });
      setName("");
      setStellarAddress("");
      setPerTxLimit("");
      setDailyLimit("");
      setCanExecute(true);
      await onRefresh();
    } catch (error) {
      setRegisterError(errorMessage(error));
    } finally {
      setRegistering(false);
    }
  }

  return (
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
  );
}
