"use client";

import { useState } from "react";
import { ActionFeedback, type useActionFlow } from "@/components/feature/ActionFlow";
import { Button } from "@/components/ui/Button";
import { Field, Input } from "@/components/ui/Field";
import { Modal } from "@/components/ui/Modal";
import { apiFetch, errorMessage } from "@/lib/api";
import type { PreparedActionDTO } from "@/lib/dto";
import { shortenAddress } from "@/lib/format";

/**
 * The two wallet-signed fund movements: wallet -> treasury and treasury ->
 * wallet/address. Each owns its own form state; the shared action flow lives
 * on the page so progress and errors render in one place.
 */

interface DepositModalProps {
  open: boolean;
  assetCode: string;
  network: string;
  flow: ReturnType<typeof useActionFlow>;
  /** Closes the modal without signing. */
  onClose: () => void;
  /** Closes the modal and reloads the page data after a confirmed deposit. */
  onDeposited: () => Promise<void>;
}

export function DepositModal({
  open,
  assetCode,
  network,
  flow,
  onClose,
  onDeposited,
}: DepositModalProps) {
  const [amount, setAmount] = useState("");

  async function handleDeposit() {
    flow.clear();
    const value = amount.trim();
    try {
      const action = await apiFetch<PreparedActionDTO>("/api/treasury/deposit/prepare", {
        method: "POST",
        body: { amount: value },
      });
      const result = await flow.run(action);
      if (result?.status === "CONFIRMED") {
        setAmount("");
        flow.succeed(`Deposited ${value} ${assetCode} into your treasury.`);
        await onDeposited();
      }
    } catch (error) {
      flow.fail(errorMessage(error));
    }
  }

  return (
    <Modal
      open={open}
      onClose={() => {
        if (!flow.busy) onClose();
      }}
      title={`Deposit ${assetCode}`}
      description="Funds move from your wallet into the treasury contract. You sign the deposit transaction with your wallet."
      footer={
        <>
          <Button variant="tertiary" onClick={onClose} disabled={flow.busy}>
            Cancel
          </Button>
          <Button onClick={handleDeposit} loading={flow.busy} disabled={amount.trim().length === 0}>
            Sign & deposit
          </Button>
        </>
      }
    >
      <div className="space-y-4">
        <Field
          label={`Amount (${assetCode})`}
          htmlFor="deposit-amount"
          hint={
            network === "testnet" && assetCode === "XLM"
              ? "Your wallet needs testnet XLM. Fund it with Friendbot if needed."
              : assetCode === "XLM"
                ? "Your wallet pays the deposit amount plus the Stellar network fee."
                : `Your wallet needs a ${assetCode} trustline and balance. The deposit amount is transferred to the treasury contract.`
          }
        >
          <Input
            id="deposit-amount"
            inputMode="decimal"
            placeholder="100"
            value={amount}
            onChange={(event) => setAmount(event.target.value)}
            disabled={flow.busy}
            autoFocus
          />
        </Field>
        <ActionFeedback progress={flow.progress} error={flow.error} />
      </div>
    </Modal>
  );
}

interface WithdrawModalProps {
  open: boolean;
  assetCode: string;
  flow: ReturnType<typeof useActionFlow>;
  onClose: () => void;
  /** Closes the modal and reloads the page data after a confirmed withdrawal. */
  onWithdrawn: () => Promise<void>;
}

export function WithdrawModal({ open, assetCode, flow, onClose, onWithdrawn }: WithdrawModalProps) {
  const [to, setTo] = useState("");
  const [amount, setAmount] = useState("");

  async function handleWithdraw() {
    flow.clear();
    const value = amount.trim();
    const destination = to.trim();
    try {
      const action = await apiFetch<PreparedActionDTO>("/api/treasury/withdraw/prepare", {
        method: "POST",
        body: { to: destination, amount: value },
      });
      const result = await flow.run(action);
      if (result?.status === "CONFIRMED") {
        setTo("");
        setAmount("");
        flow.succeed(`Withdrew ${value} ${assetCode} to ${shortenAddress(destination)}.`);
        await onWithdrawn();
      }
    } catch (error) {
      flow.fail(errorMessage(error));
    }
  }

  return (
    <Modal
      open={open}
      onClose={() => {
        if (!flow.busy) onClose();
      }}
      title={`Withdraw ${assetCode}`}
      description="Only the treasury owner can withdraw. Withdrawals are not subject to payment policy limits, but still require your signature."
      footer={
        <>
          <Button variant="tertiary" onClick={onClose} disabled={flow.busy}>
            Cancel
          </Button>
          <Button
            onClick={handleWithdraw}
            loading={flow.busy}
            disabled={amount.trim().length === 0 || to.trim().length === 0}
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
            value={to}
            onChange={(event) => setTo(event.target.value)}
            disabled={flow.busy}
            autoFocus
          />
        </Field>
        <Field label={`Amount (${assetCode})`} htmlFor="withdraw-amount">
          <Input
            id="withdraw-amount"
            inputMode="decimal"
            placeholder="25"
            value={amount}
            onChange={(event) => setAmount(event.target.value)}
            disabled={flow.busy}
          />
        </Field>
        <ActionFeedback progress={flow.progress} error={flow.error} />
      </div>
    </Modal>
  );
}
