"use client";

import { Checkbox, Field, Input, Select, Textarea } from "@/components/ui/Field";
import type { PolicyDTO } from "@/lib/dto";
import { formatExactAmount } from "@/lib/format";

export interface PolicyFormState {
  perTxLimit: string;
  dailyLimit: string;
  approvalThreshold: string;
  startHour: number;
  endHour: number;
  allowedRecipientsText: string;
  active: boolean;
}

export const EMPTY_POLICY_FORM: PolicyFormState = {
  perTxLimit: "",
  dailyLimit: "",
  approvalThreshold: "",
  startHour: 0,
  endHour: 24,
  allowedRecipientsText: "",
  active: true,
};

export function policyFormFromDTO(policy: PolicyDTO): PolicyFormState {
  return {
    perTxLimit: formatExactAmount(policy.perTxLimitStroops),
    dailyLimit: formatExactAmount(policy.dailyLimitStroops),
    approvalThreshold: formatExactAmount(policy.approvalThresholdStroops),
    startHour: policy.startHour,
    endHour: policy.endHour,
    allowedRecipientsText: policy.allowedRecipients.join("\n"),
    active: policy.active,
  };
}

export function policyFormToPayload(state: PolicyFormState) {
  return {
    perTxLimit: state.perTxLimit.trim(),
    dailyLimit: state.dailyLimit.trim(),
    approvalThreshold: state.approvalThreshold.trim(),
    startHour: state.startHour,
    endHour: state.endHour,
    allowedRecipients: state.allowedRecipientsText
      .split(/[\n,]/)
      .map((line) => line.trim())
      .filter((line) => line.length > 0),
    active: state.active,
  };
}

const HOURS_START = Array.from({ length: 24 }, (_, hour) => hour);
const HOURS_END = Array.from({ length: 24 }, (_, index) => index + 1);

function hourLabel(hour: number): string {
  return `${hour.toString().padStart(2, "0")}:00 UTC`;
}

interface PolicyFieldsProps {
  state: PolicyFormState;
  onChange: (next: PolicyFormState) => void;
  assetCode: string;
  idPrefix: string;
  disabled?: boolean;
}

export function PolicyFields({ state, onChange, assetCode, idPrefix, disabled }: PolicyFieldsProps) {
  const set = <K extends keyof PolicyFormState>(key: K, value: PolicyFormState[K]) =>
    onChange({ ...state, [key]: value });

  return (
    <div className="space-y-5">
      <div className="grid gap-4 sm:grid-cols-3">
        <Field
          label="Per-transaction limit"
          htmlFor={`${idPrefix}-per-tx`}
          hint={`Maximum amount per payment, in ${assetCode}.`}
        >
          <Input
            id={`${idPrefix}-per-tx`}
            inputMode="decimal"
            placeholder="100"
            value={state.perTxLimit}
            onChange={(event) => set("perTxLimit", event.target.value)}
            disabled={disabled}
            required
          />
        </Field>
        <Field
          label="Daily limit"
          htmlFor={`${idPrefix}-daily`}
          hint="Total that can leave the treasury per UTC day."
        >
          <Input
            id={`${idPrefix}-daily`}
            inputMode="decimal"
            placeholder="500"
            value={state.dailyLimit}
            onChange={(event) => set("dailyLimit", event.target.value)}
            disabled={disabled}
            required
          />
        </Field>
        <Field
          label="Owner approval threshold"
          htmlFor={`${idPrefix}-threshold`}
          hint="Payments at or above this amount need explicit owner approval."
        >
          <Input
            id={`${idPrefix}-threshold`}
            inputMode="decimal"
            placeholder="250"
            value={state.approvalThreshold}
            onChange={(event) => set("approvalThreshold", event.target.value)}
            disabled={disabled}
            required
          />
        </Field>
      </div>

      <div className="grid gap-4 sm:grid-cols-2">
        <Field
          label="Allowed start hour"
          htmlFor={`${idPrefix}-start`}
          hint="Payments are only allowed from this hour (UTC)."
        >
          <Select
            id={`${idPrefix}-start`}
            value={state.startHour}
            onChange={(event) => set("startHour", Number(event.target.value))}
            disabled={disabled}
          >
            {HOURS_START.map((hour) => (
              <option key={hour} value={hour}>
                {hourLabel(hour)}
              </option>
            ))}
          </Select>
        </Field>
        <Field
          label="Allowed end hour"
          htmlFor={`${idPrefix}-end`}
          hint="End hour is exclusive. Start 00 / end 24 allows payments all day. Start later than end wraps overnight."
        >
          <Select
            id={`${idPrefix}-end`}
            value={state.endHour}
            onChange={(event) => set("endHour", Number(event.target.value))}
            disabled={disabled}
          >
            {HOURS_END.map((hour) => (
              <option key={hour} value={hour}>
                {hourLabel(hour)}
              </option>
            ))}
          </Select>
        </Field>
      </div>

      <Field
        label="Allowed recipients"
        htmlFor={`${idPrefix}-recipients`}
        optional
        hint="One Stellar account address (G…) per line. Leave empty to allow any valid recipient."
      >
        <Textarea
          id={`${idPrefix}-recipients`}
          rows={3}
          className="font-mono text-sm"
          placeholder="G…&#10;G…"
          value={state.allowedRecipientsText}
          onChange={(event) => set("allowedRecipientsText", event.target.value)}
          disabled={disabled}
        />
      </Field>

      <Checkbox
        id={`${idPrefix}-active`}
        label="Policy active"
        hint="When inactive, the treasury contract rejects every payment until you re-enable the policy."
        checked={state.active}
        onChange={(event) => set("active", event.target.checked)}
        disabled={disabled}
      />
    </div>
  );
}
