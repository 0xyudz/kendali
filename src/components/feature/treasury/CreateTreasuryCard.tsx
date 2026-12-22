"use client";

import { Landmark } from "lucide-react";
import { useState } from "react";
import type { useActionFlow } from "@/components/feature/ActionFlow";
import { PendingActionNotice } from "@/components/feature/PendingActionNotice";
import {
  EMPTY_POLICY_FORM,
  PolicyFields,
  policyFormToPayload,
  type PolicyFormState,
} from "@/components/feature/PolicyFields";
import { Button } from "@/components/ui/Button";
import { Card, CardHeader } from "@/components/ui/Card";
import { Field, Select } from "@/components/ui/Field";
import { apiFetch, errorMessage } from "@/lib/api";
import type { PendingActionDTO, PreparedActionDTO, PublicConfigDTO } from "@/lib/dto";
import { shortenAddress } from "@/lib/format";

interface CreateTreasuryCardProps {
  config: PublicConfigDTO;
  flow: ReturnType<typeof useActionFlow>;
  /** A deployment still awaiting a signature or ledger confirmation, if any. */
  pendingAction: PendingActionDTO | null;
  /** Reloads the page data once the deployment confirms on-chain. */
  onDeployed: () => Promise<void>;
}

/**
 * First-run panel: pick the treasury asset and initial policy, then sign the
 * factory deployment. It also owns the resume notice for an interrupted
 * deployment, because that notice quotes the asset being deployed.
 */
export function CreateTreasuryCard({
  config,
  flow,
  pendingAction,
  onDeployed,
}: CreateTreasuryCardProps) {
  const [assetCode, setAssetCode] = useState(config.assets[0]?.code ?? "USDC");
  const [policyForm, setPolicyForm] = useState<PolicyFormState>(EMPTY_POLICY_FORM);

  async function handleCreate() {
    flow.clear();
    try {
      const action = await apiFetch<PreparedActionDTO>("/api/treasury/prepare", {
        method: "POST",
        body: { assetCode, ...policyFormToPayload(policyForm) },
      });
      const result = await flow.run(action);
      if (result?.status === "CONFIRMED") {
        flow.succeed(`Your ${assetCode} treasury is live on Stellar.`);
        setPolicyForm(EMPTY_POLICY_FORM);
        await onDeployed();
      }
    } catch (error) {
      flow.fail(errorMessage(error));
    }
  }

  return (
    <>
      {pendingAction ? (
        <PendingActionNotice
          pending={pendingAction}
          kind="CREATE_TREASURY"
          flow={flow}
          subject="treasury deployment"
          confirmedMessage={`Your ${assetCode} treasury is live on Stellar.`}
          onSettled={onDeployed}
        />
      ) : null}
      <Card padding="lg">
        <CardHeader
          icon={<Landmark className="h-5 w-5" />}
          title="Create your treasury"
          description="Choose the asset your treasury holds and set the initial policy. One owner can deploy one treasury; the asset is fixed once deployed."
        />
        <div className="mt-6 space-y-6">
          <Field
            label="Treasury asset"
            htmlFor="create-asset"
            hint="Deposits, payments and withdrawals use this asset. It cannot be changed after deployment."
          >
            <Select
              id="create-asset"
              value={assetCode}
              onChange={(event) => setAssetCode(event.target.value)}
              disabled={flow.busy}
            >
              {config.assets.map((asset) => (
                <option key={asset.code} value={asset.code}>
                  {asset.code}
                  {asset.issuer ? ` · issued by ${shortenAddress(asset.issuer, 6, 6)}` : " · native Stellar asset"}
                </option>
              ))}
            </Select>
          </Field>
          <PolicyFields
            state={policyForm}
            onChange={setPolicyForm}
            assetCode={assetCode}
            idPrefix="create"
            disabled={flow.busy}
          />
          <div className="flex flex-col gap-3 border-t border-ink/10 pt-5 sm:flex-row sm:items-center sm:justify-between">
            <p className="text-sm leading-5 text-body">
              Deploying asks your wallet to sign one Stellar transaction. The factory contract creates your
              treasury and records the policy on-chain.
            </p>
            <Button
              onClick={handleCreate}
              loading={flow.busy}
              disabled={Boolean(pendingAction)}
              className="shrink-0"
            >
              Create treasury on-chain
            </Button>
          </div>
        </div>
      </Card>
    </>
  );
}
