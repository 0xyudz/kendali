"use client";

import { Checkbox, Field, Input } from "@/components/ui/Field";

export interface AgentMandateValues {
  name: string;
  perTxLimit: string;
  dailyLimit: string;
  canExecute: boolean;
}

interface AgentMandateFieldsProps {
  /** Prefix for input ids so two forms can coexist on the same page. */
  idPrefix: string;
  values: AgentMandateValues;
  onChange: (patch: Partial<AgentMandateValues>) => void;
  disabled?: boolean;
  unit: string;
  /** Shows the name input; the edit modal uses it, the register form shows it too. */
  nameField?: "full" | "compact";
  /** Renders the agent's Stellar address input (registration only). */
  addressField?: {
    value: string;
    onChange: (value: string) => void;
  };
}

/**
 * The mandate inputs shared by the registration form and the edit-mandate modal
 * so both always ask for the same limits with the same hints.
 */
export function AgentMandateFields({
  idPrefix,
  values,
  onChange,
  disabled,
  unit,
  nameField = "full",
  addressField,
}: AgentMandateFieldsProps) {
  return (
    <>
      <div className="grid gap-4 sm:grid-cols-2">
        <Field
          label="Agent name"
          htmlFor={`${idPrefix}-name`}
          hint={nameField === "full" ? "Shown in payment proposals and history." : undefined}
          className={addressField ? undefined : "sm:col-span-2"}
        >
          <Input
            id={`${idPrefix}-name`}
            placeholder="Treasury Ops Bot"
            value={values.name}
            onChange={(event) => onChange({ name: event.target.value })}
            disabled={disabled}
            maxLength={60}
          />
        </Field>
        {addressField ? (
          <Field
            label="Agent Stellar address"
            htmlFor={`${idPrefix}-address`}
            hint="The agent's own Stellar account (G…). It signs its executions with this account."
          >
            <Input
              id={`${idPrefix}-address`}
              className="font-mono text-sm"
              placeholder="G…"
              value={addressField.value}
              onChange={(event) => addressField.onChange(event.target.value)}
              disabled={disabled}
            />
          </Field>
        ) : null}
        <Field
          label={`Per-transaction limit (${unit})`}
          htmlFor={`${idPrefix}-per-tx`}
          hint="Maximum amount the agent can pay in one transaction."
        >
          <Input
            id={`${idPrefix}-per-tx`}
            inputMode="decimal"
            placeholder="10"
            value={values.perTxLimit}
            onChange={(event) => onChange({ perTxLimit: event.target.value })}
            disabled={disabled}
          />
        </Field>
        <Field
          label={`Daily limit (${unit})`}
          htmlFor={`${idPrefix}-daily`}
          hint="Maximum the agent can spend per UTC day. Must be at least the per-transaction limit."
        >
          <Input
            id={`${idPrefix}-daily`}
            inputMode="decimal"
            placeholder="50"
            value={values.dailyLimit}
            onChange={(event) => onChange({ dailyLimit: event.target.value })}
            disabled={disabled}
          />
        </Field>
      </div>
      <Checkbox
        id={`${idPrefix}-can-execute`}
        label="Allow this agent to execute payments"
        hint="When disabled, the agent can propose payments but cannot execute them on-chain."
        checked={values.canExecute}
        onChange={(event) => onChange({ canExecute: event.target.checked })}
        disabled={disabled}
      />
    </>
  );
}
