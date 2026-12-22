"use client";

import { ArrowDownToLine, ArrowUpFromLine, RefreshCw } from "lucide-react";
import { useState } from "react";
import { ActionFeedback, useActionFlow } from "@/components/feature/ActionFlow";
import { CreateTreasuryCard } from "@/components/feature/treasury/CreateTreasuryCard";
import { DepositModal, WithdrawModal } from "@/components/feature/treasury/TreasuryModals";
import { TreasuryOverview } from "@/components/feature/treasury/TreasuryOverview";
import { Alert } from "@/components/ui/Alert";
import { Button } from "@/components/ui/Button";
import { PageHeader } from "@/components/ui/Misc";
import { apiFetch, errorMessage } from "@/lib/api";
import type { PublicConfigDTO, TreasuryPageData } from "@/lib/dto";

interface TreasuryClientProps {
  initial: TreasuryPageData;
  config: PublicConfigDTO;
  address: string;
}

/**
 * Treasury page shell: loads the page data, owns the shared action flow and
 * the deposit/withdraw modal visibility. The panels that render the treasury
 * live in `components/feature/treasury/`.
 */
export function TreasuryClient({ initial, config, address }: TreasuryClientProps) {
  const [data, setData] = useState<TreasuryPageData>(initial);
  const [refreshing, setRefreshing] = useState(false);
  const [refreshError, setRefreshError] = useState<string | null>(null);
  const [depositOpen, setDepositOpen] = useState(false);
  const [withdrawOpen, setWithdrawOpen] = useState(false);
  const flow = useActionFlow(address);

  const treasury = data.treasury;

  async function refresh() {
    setRefreshing(true);
    setRefreshError(null);
    try {
      const fresh = await apiFetch<TreasuryPageData>("/api/treasury");
      setData(fresh);
    } catch (error) {
      setRefreshError(errorMessage(error));
    } finally {
      setRefreshing(false);
    }
  }

  function openDeposit() {
    flow.clear();
    setDepositOpen(true);
  }

  function closeDeposit() {
    setDepositOpen(false);
    flow.clear();
  }

  function openWithdraw() {
    flow.clear();
    setWithdrawOpen(true);
  }

  function closeWithdraw() {
    setWithdrawOpen(false);
    flow.clear();
  }

  if (!treasury) {
    return (
      <div className="space-y-6">
        <PageHeader
          eyebrow="Treasury"
          title="Deploy your on-chain treasury"
          description="A Kendali treasury is a Soroban contract owned by your wallet. Its spending policy is enforced by the contract itself — not just this interface."
        />
        <ActionFeedback progress={flow.progress} error={flow.error} />
        <CreateTreasuryCard
          config={config}
          flow={flow}
          pendingAction={data.pendingAction}
          onDeployed={refresh}
        />
      </div>
    );
  }

  return (
    <div className="space-y-6">
      <PageHeader
        eyebrow="Treasury"
        title="Your on-chain treasury"
        description="Live balance and policy state read directly from your Soroban treasury contract."
        actions={
          <>
            <Button variant="tertiary" size="sm" onClick={refresh} loading={refreshing}>
              {!refreshing ? <RefreshCw className="h-4 w-4" aria-hidden="true" /> : null}
              Refresh
            </Button>
            <Button size="sm" onClick={openDeposit} disabled={flow.busy}>
              <ArrowDownToLine className="h-4 w-4" aria-hidden="true" />
              Deposit
            </Button>
            <Button variant="secondary" size="sm" onClick={openWithdraw} disabled={flow.busy}>
              <ArrowUpFromLine className="h-4 w-4" aria-hidden="true" />
              Withdraw
            </Button>
          </>
        }
      />

      {refreshError ? (
        <Alert tone="error" title="Could not refresh treasury">
          {refreshError}
        </Alert>
      ) : null}
      <ActionFeedback progress={flow.progress} error={flow.error} />

      {data.chainError ? (
        <Alert
          tone="error"
          title="Could not read on-chain state"
          action={
            <Button variant="tertiary" size="sm" onClick={refresh} loading={refreshing}>
              Retry
            </Button>
          }
        >
          {data.chainError}
        </Alert>
      ) : null}

      <TreasuryOverview data={data} flow={flow} onRefresh={refresh} onDeposit={openDeposit} />

      <DepositModal
        open={depositOpen}
        assetCode={treasury.assetCode}
        network={config.network}
        flow={flow}
        onClose={closeDeposit}
        onDeposited={async () => {
          setDepositOpen(false);
          await refresh();
        }}
      />

      <WithdrawModal
        open={withdrawOpen}
        assetCode={treasury.assetCode}
        flow={flow}
        onClose={closeWithdraw}
        onWithdrawn={async () => {
          setWithdrawOpen(false);
          await refresh();
        }}
      />
    </div>
  );
}
