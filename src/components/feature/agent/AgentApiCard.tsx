"use client";

import { Terminal } from "lucide-react";
import { Badge } from "@/components/ui/Badge";
import { Card, CardHeader } from "@/components/ui/Card";
import { CopyButton } from "@/components/ui/CopyButton";

const ENDPOINTS: ReadonlyArray<readonly [string, string, string]> = [
  ["GET", "/api/agent/me", "Agent profile, treasury, on-chain policy and current mandate."],
  [
    "POST",
    "/api/agent/payments",
    "Propose a payment: { recipient, amount, description, invoiceReference?, idempotencyKey? }. Returns { payment, idempotent }.",
  ],
  ["GET", "/api/agent/payments/:id", "Check one of the agent's payment proposals."],
  [
    "POST",
    "/api/agent/payments/:id/execute",
    "Prepare the on-chain pay transaction for an APPROVED proposal. Returns a prepared action with xdr, hash, actionId and networkPassphrase.",
  ],
  [
    "POST",
    "/api/agent/actions/:id/submit",
    "Submit { signedXdr } after signing the prepared xdr with the agent's Stellar account.",
  ],
  ["GET", "/api/agent/actions/:id", "Poll the action until it is CONFIRMED or FAILED."],
];

const RULES = [
  "Agents can pay only below your approval threshold, within their per-transaction and daily limits, when can-execute is enabled and the treasury policy allows the payment.",
  "Payments at or above the threshold, or outside the agent mandate, become proposals that wait for your approval.",
  "Agents cannot allocate treasury funds, withdraw, pause the treasury or change the policy — those are owner-only on-chain operations.",
  "If the agent account has no XLM for network fees, fund it first; otherwise submission fails at the Stellar network.",
];

/** The curl walkthrough shown and copied as one string, so both can never drift. */
function exampleScript(appUrl: string): string {
  return `API_KEY="kd_your_agent_key"
BASE="${appUrl}"

# 1. Propose a payment (idempotent)
curl -s -X POST "$BASE/api/agent/payments" \\
  -H "Authorization: Bearer $API_KEY" \\
  -H "Content-Type: application/json" \\
  -d '{"recipient":"G_RECIPIENT","amount":"10","description":"API usage fee","idempotencyKey":"inv-1042"}'

# 2. Prepare execution for an APPROVED proposal
curl -s -X POST "$BASE/api/agent/payments/PAYMENT_ID/execute" \\
  -H "Authorization: Bearer $API_KEY"

# 3. Sign the returned xdr with the agent's Stellar account, then submit
curl -s -X POST "$BASE/api/agent/actions/ACTION_ID/submit" \\
  -H "Authorization: Bearer $API_KEY" \\
  -H "Content-Type: application/json" \\
  -d '{"signedXdr":"SIGNED_XDR"}'`;
}

/** Reference documentation for the bearer-authenticated agent API. */
export function AgentApiCard({ appUrl }: { appUrl: string }) {
  const script = exampleScript(appUrl);

  return (
    <Card padding="lg">
      <CardHeader
        icon={<Terminal className="h-5 w-5" />}
        title="Agent API"
        description="Your agent's backend uses the API key with bearer authentication. Agents sign prepared transactions with their own Stellar account; Kendali never holds agent secret keys."
      />
      <div className="mt-5 space-y-5">
        <div className="rounded-lg bg-canvas-soft p-4 text-sm leading-5 text-body">
          <p>
            <span className="font-semibold text-ink">Authentication:</span>{" "}
            <code className="font-mono text-xs text-ink">Authorization: Bearer kd_…</code>. Only agents with status
            ACTIVE are accepted. Requests are rate limited per agent.
          </p>
          <ul className="mt-3 list-disc space-y-1 pl-5">
            {RULES.map((rule) => (
              <li key={rule}>{rule}</li>
            ))}
          </ul>
        </div>

        <ol className="space-y-3 text-sm leading-5">
          {ENDPOINTS.map(([method, path, description]) => (
            <li key={`${method}-${path}`} className="flex flex-col gap-1 sm:flex-row sm:items-start sm:gap-3">
              <span className="flex shrink-0 items-center gap-2">
                <Badge tone={method === "GET" ? "neutral" : "dark"} className="px-2 py-0.5 font-mono text-xs">
                  {method}
                </Badge>
                <code className="font-mono text-xs text-ink">{path}</code>
              </span>
              <span className="text-body">{description}</span>
            </li>
          ))}
        </ol>

        <div>
          <div className="mb-2 flex items-center justify-between gap-3">
            <p className="text-sm font-semibold text-ink">Example: propose and execute within the mandate</p>
            <CopyButton value={script} label="Copy agent API example" />
          </div>
          <pre className="code-block">{script}</pre>
        </div>
      </div>
    </Card>
  );
}
