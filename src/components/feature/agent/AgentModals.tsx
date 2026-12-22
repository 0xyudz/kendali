"use client";

import { useState } from "react";
import type { useActionFlow } from "@/components/feature/ActionFlow";
import { AgentMandateFields, type AgentMandateValues } from "@/components/feature/agent/AgentMandateFields";
import type { NewAgentKey } from "@/components/feature/agent/NewAgentKeyCard";
import { Alert } from "@/components/ui/Alert";
import { Button } from "@/components/ui/Button";
import { Modal } from "@/components/ui/Modal";
import { apiFetch, errorMessage } from "@/lib/api";
import type { AgentDTO, PreparedActionDTO } from "@/lib/dto";
import { formatExactAmount } from "@/lib/format";

/**
 * The three agent dialogs. Each one is mounted only while it has a target, so
 * its form state starts from that agent and disappears when the dialog closes.
 * On-chain steps go through the page's shared action flow via `runAction`.
 */

interface EditMandateModalProps {
  target: AgentDTO;
  unit: string;
  flow: ReturnType<typeof useActionFlow>;
  /** Runs the prepared update through the page's wallet flow. */
  runAction: (agent: AgentDTO, action: PreparedActionDTO, successMessage: string) => Promise<void>;
  onClose: () => void;
  onRefresh: () => Promise<void>;
}

export function EditMandateModal({ target, unit, flow, runAction, onClose, onRefresh }: EditMandateModalProps) {
  const [form, setForm] = useState<AgentMandateValues>(() => ({
    name: target.name,
    perTxLimit: formatExactAmount(target.perTxLimitStroops),
    dailyLimit: formatExactAmount(target.dailyLimitStroops),
    canExecute: target.canExecute,
  }));
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function handleSave() {
    setError(null);
    setSaving(true);
    try {
      const response = await apiFetch<{ action: PreparedActionDTO | null; agent: AgentDTO }>(
        `/api/agents/${target.id}/update`,
        {
          method: "POST",
          body: {
            name: form.name.trim(),
            perTxLimit: form.perTxLimit.trim(),
            dailyLimit: form.dailyLimit.trim(),
            canExecute: form.canExecute,
          },
        },
      );
      onClose();
      if (!response.action) {
        flow.clear();
        flow.succeed("Saved. This agent is not on-chain yet — the new mandate applies when you activate it.");
        await onRefresh();
        return;
      }
      await runAction(target, response.action, `Agent ${form.name.trim()} updated on-chain.`);
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setSaving(false);
    }
  }

  return (
    <Modal
      open
      onClose={() => {
        if (!saving && !flow.busy) onClose();
      }}
      title={`Edit mandate · ${target.name}`}
      description={
        target.status === "PENDING"
          ? "This agent is not on-chain yet. Changes are saved immediately and will be applied when you activate it."
          : "Saving prepares an on-chain transaction you sign with your wallet. The new limits apply once it confirms."
      }
      footer={
        <>
          <Button variant="tertiary" onClick={onClose} disabled={saving || flow.busy}>
            Cancel
          </Button>
          <Button
            onClick={handleSave}
            loading={saving}
            disabled={
              flow.busy ||
              form.name.trim().length === 0 ||
              form.perTxLimit.trim().length === 0 ||
              form.dailyLimit.trim().length === 0
            }
          >
            {target.status === "PENDING" ? "Save changes" : "Sign & update on-chain"}
          </Button>
        </>
      }
    >
      <div className="space-y-4">
        <AgentMandateFields
          idPrefix="edit-agent"
          unit={unit}
          disabled={saving}
          nameField="compact"
          values={form}
          onChange={(patch) => setForm((current) => ({ ...current, ...patch }))}
        />
        {error ? (
          <Alert tone="error" title="Could not update agent">
            {error}
          </Alert>
        ) : null}
      </div>
    </Modal>
  );
}

interface RotateAgentKeyModalProps {
  target: AgentDTO;
  onClose: () => void;
  /** Reported so other agent actions are disabled while the request runs. */
  onBusyChange: (busy: boolean) => void;
  /** Receives the new key so the page can show it once. */
  onKeyRotated: (newAgent: NewAgentKey) => void;
  onRefresh: () => Promise<void>;
}

export function RotateAgentKeyModal({
  target,
  onClose,
  onBusyChange,
  onKeyRotated,
  onRefresh,
}: RotateAgentKeyModalProps) {
  const [rotating, setRotating] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function handleRotate() {
    setError(null);
    setRotating(true);
    onBusyChange(true);
    try {
      const response = await apiFetch<{ agent: AgentDTO; apiKey: string }>(
        `/api/agents/${target.id}/rotate-key`,
        { method: "POST" },
      );
      onClose();
      onKeyRotated({ ...response, reason: "rotated" });
      await onRefresh();
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setRotating(false);
      onBusyChange(false);
    }
  }

  return (
    <Modal
      open
      onClose={() => {
        if (!rotating) onClose();
      }}
      title={`Rotate API key for ${target.name}?`}
      description="A new API key is issued immediately and the previous key stops working at once. Your agent's backend must be updated with the new key before its next request."
      footer={
        <>
          <Button variant="tertiary" onClick={onClose} disabled={rotating}>
            Cancel
          </Button>
          <Button onClick={handleRotate} loading={rotating}>
            Rotate key
          </Button>
        </>
      }
    >
      {error ? (
        <Alert tone="error" title="Could not rotate API key">
          {error}
        </Alert>
      ) : (
        <p className="text-sm leading-5 text-body">
          Rotating does not change the agent&apos;s on-chain mandate or status. The new key is shown once and
          stored only as a hash.
        </p>
      )}
    </Modal>
  );
}

interface RevokeAgentModalProps {
  target: AgentDTO;
  runAction: (agent: AgentDTO, action: PreparedActionDTO, successMessage: string) => Promise<void>;
  onClose: () => void;
  /** Reported so other agent actions are disabled while the request runs. */
  onBusyChange: (busy: boolean) => void;
}

export function RevokeAgentModal({ target, runAction, onClose, onBusyChange }: RevokeAgentModalProps) {
  const [revoking, setRevoking] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function handleRevoke() {
    setError(null);
    setRevoking(true);
    onBusyChange(true);
    try {
      const action = await apiFetch<PreparedActionDTO>(`/api/agents/${target.id}/revoke`, {
        method: "POST",
      });
      onClose();
      await runAction(
        target,
        action,
        `Agent ${target.name} revoked on-chain. Its API key stops working immediately.`,
      );
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setRevoking(false);
      onBusyChange(false);
    }
  }

  return (
    <Modal
      open
      onClose={() => {
        if (!revoking) onClose();
      }}
      title={`Revoke ${target.name}?`}
      description="Revoking removes the agent's mandate on-chain and cannot be undone. The agent's API key stops working immediately and it can no longer propose or execute payments."
      footer={
        <>
          <Button variant="tertiary" onClick={onClose} disabled={revoking}>
            Cancel
          </Button>
          <Button variant="danger" onClick={handleRevoke} loading={revoking}>
            Sign & revoke on-chain
          </Button>
        </>
      }
    >
      {error ? (
        <Alert tone="error" title="Could not revoke agent">
          {error}
        </Alert>
      ) : (
        <p className="text-sm leading-5 text-body">
          You will be asked to sign the revocation transaction with your owner wallet. To automate again later, register
          a new agent with a different Stellar account.
        </p>
      )}
    </Modal>
  );
}
