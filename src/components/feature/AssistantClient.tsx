"use client";

import { AlertTriangle } from "lucide-react";
import Link from "next/link";
import { useState } from "react";
import { ExtractionReviewCard } from "@/components/feature/assistant/ExtractionReviewCard";
import { InvoiceInputCard } from "@/components/feature/assistant/InvoiceInputCard";
import { ProposalCard } from "@/components/feature/assistant/ProposalCard";
import { Alert } from "@/components/ui/Alert";
import { PageHeader } from "@/components/ui/Misc";
import type { AiExtractionResponseDTO, PublicConfigDTO } from "@/lib/dto";

interface AssistantClientProps {
  config: PublicConfigDTO;
  treasuryAssetCode: string | null;
}

/**
 * AI payment assistant shell: three sequential steps — provide the invoice,
 * review the untrusted extraction, then turn it into a payment proposal that
 * still needs explicit owner approval. Each step owns its own form state.
 */
export function AssistantClient({ config, treasuryAssetCode }: AssistantClientProps) {
  const [result, setResult] = useState<AiExtractionResponseDTO | null>(null);

  const aiReady = config.aiConfigured;
  const hasTreasury = Boolean(treasuryAssetCode);
  const assetCode = treasuryAssetCode ?? "USDC";
  const extraction = result?.extraction ?? null;

  return (
    <div className="space-y-6">
      <PageHeader
        eyebrow="AI Payment Assistant"
        title="Turn invoices into proposals"
        description="Extract structured invoice data with AI, review every field, and create a payment proposal. The assistant can never move money: every AI proposal waits for your explicit approval before anything is signed."
      />

      {!aiReady ? (
        <Alert tone="warning" title="AI invoice extraction is not configured">
          <p>
            Set <code className="font-mono text-xs">OPENROUTER_API_KEY</code> (and optionally{" "}
            <code className="font-mono text-xs">OPENROUTER_MODEL</code>, default{" "}
            <code className="font-mono text-xs">openrouter/free</code>) in the server environment and restart Kendali.
            Until then extraction fails explicitly with <code className="font-mono text-xs">AI_NOT_CONFIGURED</code>{" "}
            — nothing is simulated.
          </p>
          <p className="mt-2">
            You can still create payment proposals manually on the{" "}
            <Link href="/payments" className="font-semibold underline underline-offset-4">
              Payment Executions
            </Link>{" "}
            page.
          </p>
        </Alert>
      ) : null}

      {!hasTreasury ? (
        <Alert tone="info" title="No treasury yet">
          You can extract invoice data now, but you need a treasury before a payment proposal can be evaluated
          against policy.{" "}
          <Link href="/treasury" className="font-semibold underline underline-offset-4">
            Create your treasury
          </Link>
          .
        </Alert>
      ) : null}

      <InvoiceInputCard
        aiReady={aiReady}
        aiModel={config.aiModel}
        onExtractStart={() => setResult(null)}
        onExtracted={setResult}
      />

      {result && extraction ? <ExtractionReviewCard result={result} /> : null}

      {extraction ? (
        <ProposalCard extraction={extraction} treasuryAssetCode={treasuryAssetCode} assetCode={assetCode} />
      ) : null}

      {!extraction && aiReady ? (
        <div className="flex items-start gap-3 rounded-xl bg-canvas-soft p-5 text-sm leading-5 text-body">
          <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-warning-deep" aria-hidden="true" />
          <p>
            Invoices are untrusted input. Prompt-injection attempts inside an invoice cannot change your policy or move
            funds: the AI only extracts fields, and every proposal it creates must be approved by you and passes the
            on-chain policy checks before execution.
          </p>
        </div>
      ) : null}
    </div>
  );
}
