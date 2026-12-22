"use client";

import { PieChart, RefreshCw } from "lucide-react";
import Link from "next/link";
import { useState } from "react";
import { ActionFeedback, useActionFlow } from "@/components/feature/ActionFlow";
import { PendingActionNotice } from "@/components/feature/PendingActionNotice";
import { AllocationExecuteCard } from "@/components/feature/allocation/AllocationExecuteCard";
import { AllocationHistory } from "@/components/feature/allocation/AllocationHistory";
import { AllocationRulesPanel } from "@/components/feature/allocation/AllocationRulesPanel";
import { Alert } from "@/components/ui/Alert";
import { Button, buttonClasses } from "@/components/ui/Button";
import { Card } from "@/components/ui/Card";
import { EmptyState } from "@/components/ui/EmptyState";
import { PageHeader } from "@/components/ui/Misc";
import { apiFetch, errorMessage } from "@/lib/api";
import type { AllocationPageData } from "@/lib/dto";

interface AllocationClientProps {
  initial: AllocationPageData;
  address: string;
  assetCode: string | null;
}

/**
 * Revenue allocation page shell: loads the page data, owns the shared action
 * flow and the pending-execution resume notice. The rule editor, the execution
 * card and the history panels live in `components/feature/allocation/`.
 */
export function AllocationClient({ initial, address, assetCode }: AllocationClientProps) {
  const [data, setData] = useState<AllocationPageData>(initial);
  const [refreshing, setRefreshing] = useState(false);
  const [refreshError, setRefreshError] = useState<string | null>(null);
  const [executing, setExecuting] = useState(false);
  const flow = useActionFlow(address);

  const unit = assetCode ?? "USDC";
  const chainRules = data.chainRules;

  async function refresh() {
    setRefreshing(true);
    setRefreshError(null);
    try {
      const fresh = await apiFetch<AllocationPageData>("/api/allocations");
      setData(fresh);
    } catch (error) {
      setRefreshError(errorMessage(error));
    } finally {
      setRefreshing(false);
    }
  }

  if (!assetCode) {
    return (
      <div className="space-y-6">
        <PageHeader
          eyebrow="Revenue Allocation"
          title="Split treasury revenue by rule"
          description="Define percentage splits on-chain, preview how any amount divides across destinations, and execute the split in one signed transaction."
        />
        <Card padding="lg">
          <EmptyState
            icon={PieChart}
            title="No treasury yet"
            description="Deploy your treasury before configuring allocation rules. Splits are stored in and executed by your treasury contract."
            action={
              <Link href="/treasury" className={buttonClasses("primary", "md")}>
                Go to Treasury
              </Link>
            }
          />
        </Card>
      </div>
    );
  }

  return (
    <div className="space-y-6">
      <PageHeader
        eyebrow="Revenue Allocation"
        title="Split treasury revenue by rule"
        description="Allocation rules live in your Soroban treasury contract. The contract splits any amount using largest-remainder rounding so every stroop is accounted for, and only the owner can trigger a split."
        actions={
          <Button variant="tertiary" size="sm" onClick={refresh} loading={refreshing}>
            {!refreshing ? <RefreshCw className="h-4 w-4" aria-hidden="true" /> : null}
            Refresh
          </Button>
        }
      />

      {refreshError ? (
        <Alert tone="error" title="Could not refresh allocations">
          {refreshError}
        </Alert>
      ) : null}
      {data.chainError ? (
        <Alert tone="error" title="Could not read on-chain allocation rules">
          {data.chainError}
        </Alert>
      ) : null}
      <ActionFeedback progress={flow.progress} error={flow.error} />
      {data.pendingAction ? (
        <PendingActionNotice
          pending={data.pendingAction}
          kind="EXECUTE_ALLOCATION"
          flow={flow}
          subject="allocation execution"
          confirmedMessage="Allocation settled on-chain. A receipt was created."
          onSettled={refresh}
        />
      ) : null}

      <AllocationRulesPanel
        chainRules={chainRules}
        unit={unit}
        flow={flow}
        executing={executing}
        onRefresh={refresh}
      />

      <AllocationExecuteCard
        chainRules={chainRules}
        unit={unit}
        balanceStroops={data.balanceStroops}
        hasPendingAction={Boolean(data.pendingAction)}
        flow={flow}
        executing={executing}
        onExecutingChange={setExecuting}
        onRefresh={refresh}
      />

      <AllocationHistory runs={data.runs} ruleSets={data.ruleSets} />
    </div>
  );
}
