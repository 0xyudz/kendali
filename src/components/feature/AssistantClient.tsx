"use client";

import {
  AlertTriangle,
  CheckCircle2,
  FileText,
  Link2,
  RefreshCw,
  Sparkles,
  Upload,
} from "lucide-react";
import Link from "next/link";
import { useEffect, useState } from "react";
import { Alert } from "@/components/ui/Alert";
import { Badge } from "@/components/ui/Badge";
import { Button, buttonClasses } from "@/components/ui/Button";
import { Card, CardHeader } from "@/components/ui/Card";
import { Field, Input, Textarea } from "@/components/ui/Field";
import { PageHeader } from "@/components/ui/Misc";
import { apiFetch, ApiError, errorMessage } from "@/lib/api";
import type {
  AiExtractionResponseDTO,
  InvoiceExtractionDTO,
  PaymentDTO,
  PolicyPreviewDTO,
  PublicConfigDTO,
} from "@/lib/dto";
import { formatAmount, shortenAddress } from "@/lib/format";

const MAX_FILE_BYTES = 10 * 1024 * 1024;
const MAX_TEXT_CHARS = 50_000;
const ACCEPTED_FILES = ".png,.jpg,.jpeg,.webp,.pdf,image/png,image/jpeg,image/webp,application/pdf";
const AMOUNT_PATTERN = /^\d+(\.\d{1,7})?$/;

function makeIdempotencyKey(): string {
  try {
    if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
      return crypto.randomUUID();
    }
  } catch {
    // fall through to a non-crypto unique key
  }
  return `ai-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 12)}`;
}

interface AssistantClientProps {
  config: PublicConfigDTO;
  treasuryAssetCode: string | null;
}

export function AssistantClient({ config, treasuryAssetCode }: AssistantClientProps) {
  const [mode, setMode] = useState<"file" | "text">("file");
  const [file, setFile] = useState<File | null>(null);
  const [text, setText] = useState("");

  const [extracting, setExtracting] = useState(false);
  const [extractError, setExtractError] = useState<string | null>(null);
  const [extractErrorCode, setExtractErrorCode] = useState<string | null>(null);
  const [result, setResult] = useState<AiExtractionResponseDTO | null>(null);

  const [recipient, setRecipient] = useState("");
  const [amount, setAmount] = useState("");
  const [description, setDescription] = useState("");
  const [invoiceReference, setInvoiceReference] = useState("");
  const [amountNote, setAmountNote] = useState<string | null>(null);
  const [idempotencyKey, setIdempotencyKey] = useState("");

  const [previewing, setPreviewing] = useState(false);
  const [preview, setPreview] = useState<PolicyPreviewDTO | null>(null);
  const [previewError, setPreviewError] = useState<string | null>(null);

  const [creating, setCreating] = useState(false);
  const [createError, setCreateError] = useState<string | null>(null);
  const [created, setCreated] = useState<{ payment: PaymentDTO; idempotent: boolean } | null>(null);

  useEffect(() => {
    setIdempotencyKey(makeIdempotencyKey());
  }, []);

  const aiReady = config.aiConfigured;
  const hasTreasury = Boolean(treasuryAssetCode);
  const assetCode = treasuryAssetCode ?? "USDC";

  function applyExtraction(extraction: InvoiceExtractionDTO) {
    const vendor = extraction.vendor_name?.trim() || null;
    const invoiceNumber = extraction.invoice_number?.trim() || null;
    const extractedDescription = extraction.payment_description?.trim() || null;
    const fallbackDescription = [vendor ?? "Invoice", invoiceNumber ? `#${invoiceNumber}` : null]
      .filter(Boolean)
      .join(" ");
    const suggestedDescription = (extractedDescription ?? (fallbackDescription || "Invoice payment")).slice(0, 140);

    setRecipient(extraction.recipient_address?.trim() ?? "");
    setDescription(suggestedDescription);
    setInvoiceReference(invoiceNumber ?? "");

    const total = extraction.total?.trim() ?? "";
    const currency = extraction.currency?.trim().toUpperCase() ?? "";
    if (total && treasuryAssetCode && currency === treasuryAssetCode.toUpperCase() && AMOUNT_PATTERN.test(total)) {
      setAmount(total);
      setAmountNote(null);
    } else {
      setAmount("");
      if (total) {
        setAmountNote(
          currency && treasuryAssetCode && currency !== treasuryAssetCode.toUpperCase()
            ? `The invoice total is ${total} ${currency}, but this treasury holds ${treasuryAssetCode}. Enter the amount in ${treasuryAssetCode} manually.`
            : `The extracted total "${total}" could not be matched to ${assetCode}. Enter the amount in ${assetCode} manually.`,
        );
      } else {
        setAmountNote(`No total was extracted. Enter the amount in ${assetCode} manually.`);
      }
    }
    setPreview(null);
    setPreviewError(null);
    setCreated(null);
    setCreateError(null);
  }

  async function handleExtract() {
    setExtractError(null);
    setExtractErrorCode(null);
    setResult(null);
    setPreview(null);
    setCreated(null);
    setCreateError(null);

    if (mode === "file") {
      if (!file) {
        setExtractError("Choose an invoice image or PDF first.");
        return;
      }
      if (file.size > MAX_FILE_BYTES) {
        setExtractError("Invoice files must be 10 MB or smaller.");
        return;
      }
    } else if (text.trim().length === 0) {
      setExtractError("Paste invoice text first.");
      return;
    } else if (text.trim().length > MAX_TEXT_CHARS) {
      setExtractError(`Invoice text must be ${MAX_TEXT_CHARS.toLocaleString("en-US")} characters or fewer.`);
      return;
    }

    setExtracting(true);
    try {
      let response: AiExtractionResponseDTO;
      if (mode === "file" && file) {
        const form = new FormData();
        form.append("file", file);
        response = await apiFetch<AiExtractionResponseDTO>("/api/ai/extract-invoice", {
          method: "POST",
          body: form,
        });
      } else {
        response = await apiFetch<AiExtractionResponseDTO>("/api/ai/extract-invoice", {
          method: "POST",
          body: { text: text.trim() },
        });
      }
      setResult(response);
      applyExtraction(response.extraction);
    } catch (error) {
      if (error instanceof ApiError) setExtractErrorCode(error.code);
      setExtractError(errorMessage(error));
    } finally {
      setExtracting(false);
    }
  }

  async function handlePreview() {
    setPreviewError(null);
    setPreview(null);
    setPreviewing(true);
    try {
      const response = await apiFetch<{ preview: PolicyPreviewDTO }>("/api/payments/preview", {
        method: "POST",
        body: { recipient: recipient.trim(), amount: amount.trim() },
      });
      setPreview(response.preview);
    } catch (error) {
      setPreviewError(errorMessage(error));
    } finally {
      setPreviewing(false);
    }
  }

  async function handleCreate() {
    setCreateError(null);
    setCreated(null);
    setCreating(true);
    try {
      const key = idempotencyKey || makeIdempotencyKey();
      const response = await apiFetch<{ payment: PaymentDTO; idempotent: boolean }>(
        "/api/assistant/payments",
        {
          method: "POST",
          body: {
            recipient: recipient.trim(),
            amount: amount.trim(),
            description: description.trim(),
            invoiceReference: invoiceReference.trim() || null,
            idempotencyKey: key,
          },
        },
      );
      setCreated(response);
      setPreview(null);
      setIdempotencyKey(makeIdempotencyKey());
    } catch (error) {
      setCreateError(errorMessage(error));
    } finally {
      setCreating(false);
    }
  }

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

      <Card padding="lg">
        <CardHeader
          icon={<Sparkles className="h-5 w-5" />}
          title="1 · Provide the invoice"
          description="Upload an image or PDF (max 10 MB), or paste the invoice text. Invoice content is treated as untrusted data by the extraction model."
          action={
            aiReady && config.aiModel ? (
              <Badge tone="outline" className="hidden sm:inline-flex">
                {config.aiModel}
              </Badge>
            ) : null
          }
        />

        <div className="mt-5 inline-flex rounded-pill bg-canvas-soft p-1" role="tablist" aria-label="Invoice input type">
          <button
            type="button"
            role="tab"
            aria-selected={mode === "file"}
            onClick={() => setMode("file")}
            className={`inline-flex items-center gap-2 rounded-pill px-4 py-2 text-sm font-semibold transition-colors ${
              mode === "file" ? "bg-canvas text-ink shadow-toast" : "text-body hover:text-ink"
            }`}
          >
            <Upload className="h-4 w-4" aria-hidden="true" />
            Upload file
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={mode === "text"}
            onClick={() => setMode("text")}
            className={`inline-flex items-center gap-2 rounded-pill px-4 py-2 text-sm font-semibold transition-colors ${
              mode === "text" ? "bg-canvas text-ink shadow-toast" : "text-body hover:text-ink"
            }`}
          >
            <FileText className="h-4 w-4" aria-hidden="true" />
            Paste text
          </button>
        </div>

        {mode === "file" ? (
          <div className="mt-5 space-y-2">
            <label htmlFor="invoice-file" className="field-label">
              Invoice file
            </label>
            <input
              id="invoice-file"
              type="file"
              accept={ACCEPTED_FILES}
              onChange={(event) => setFile(event.target.files?.[0] ?? null)}
              disabled={!aiReady || extracting}
              className="block w-full cursor-pointer rounded-md border border-ink bg-canvas text-sm text-body file:mr-4 file:cursor-pointer file:rounded-l-md file:border-0 file:bg-canvas-soft file:px-4 file:py-3 file:text-sm file:font-semibold file:text-ink hover:file:bg-primary-pale disabled:cursor-not-allowed disabled:opacity-60"
            />
            <p className="field-hint">
              PNG, JPEG, WebP or PDF. {file ? `${file.name} · ${(file.size / 1024).toFixed(1)} KB` : "No file selected."}
            </p>
          </div>
        ) : (
          <Field
            label="Invoice text"
            htmlFor="invoice-text"
            className="mt-5"
            hint={`${text.trim().length.toLocaleString("en-US")} / ${MAX_TEXT_CHARS.toLocaleString("en-US")} characters`}
          >
            <Textarea
              id="invoice-text"
              rows={7}
              placeholder="Paste the invoice text here, including vendor, invoice number, line items, total and any payment details."
              value={text}
              onChange={(event) => setText(event.target.value)}
              disabled={!aiReady || extracting}
            />
          </Field>
        )}

        {extractError ? (
          <Alert tone="error" title="Extraction failed" className="mt-5">
            <p>{extractError}</p>
            {extractErrorCode === "AI_NOT_CONFIGURED" ? (
              <p className="mt-1">Configure a real OPENROUTER_API_KEY on the server and restart the app.</p>
            ) : null}
          </Alert>
        ) : null}

        <div className="mt-5 flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
          <p className="text-sm leading-5 text-body">
            {aiReady
              ? `Extraction uses ${config.aiModel ?? "the configured free model"} via OpenRouter and returns validated structured data. The model actually used is shown with the result. Nothing is submitted on-chain.`
              : "Extraction is disabled until the AI provider is configured."}
          </p>
          <Button
            onClick={handleExtract}
            loading={extracting}
            disabled={!aiReady}
            className="shrink-0"
          >
            <Sparkles className="h-4 w-4" aria-hidden="true" />
            Extract invoice data
          </Button>
        </div>
      </Card>

      {extraction && result ? (
        <Card padding="lg">
          <CardHeader
            icon={<FileText className="h-5 w-5" />}
            title="2 · Review the extracted data"
            description="AI output is untrusted. Check every value against the original invoice before creating a proposal."
            action={
              <div className="flex flex-wrap gap-2">
                <Badge tone="outline">{result.model}</Badge>
                <Badge tone={extraction.confidence >= 0.8 ? "positive" : "warning"}>
                  {Math.round(extraction.confidence * 100)}% confidence
                </Badge>
              </div>
            }
          />
          {extraction.uncertain_fields.length > 0 ? (
            <Alert tone="warning" title="Some fields are uncertain" className="mt-6">
              <p>
                The model flagged these fields as missing, partial, or ambiguous:{" "}
                <span className="font-mono text-xs">{extraction.uncertain_fields.join(", ")}</span>. Verify them against
                the original invoice before creating a proposal.
              </p>
            </Alert>
          ) : null}
          <dl className="mt-6 grid gap-x-6 gap-y-4 text-sm sm:grid-cols-2 lg:grid-cols-3">
            {[
              ["Recipient / vendor", extraction.vendor_name],
              ["Invoice number", extraction.invoice_number],
              ["Invoice date", extraction.invoice_date],
              ["Due date", extraction.due_date],
              ["Currency", extraction.currency],
              ["Subtotal", extraction.subtotal],
              ["Tax", extraction.tax],
              ["Total", extraction.total],
              ["Payment terms", extraction.payment_terms],
              ["Payment description", extraction.payment_description],
              ["Recipient address on invoice", extraction.recipient_address],
            ].map(([label, value]) => (
              <div key={label} className="min-w-0">
                <dt className="text-xs font-semibold uppercase tracking-[0.1em] text-body">{label}</dt>
                <dd className={`mt-1 break-words font-medium ${value === null ? "text-body" : "text-ink"}`}>
                  {value ?? "Not found on invoice"}
                </dd>
              </div>
            ))}
            {extraction.notes ? (
              <div className="min-w-0 sm:col-span-2 lg:col-span-3">
                <dt className="text-xs font-semibold uppercase tracking-[0.1em] text-body">Notes</dt>
                <dd className="mt-1 break-words font-medium text-ink">{extraction.notes}</dd>
              </div>
            ) : null}
          </dl>

          {extraction.line_items.length > 0 ? (
            <div className="mt-6 overflow-x-auto">
              <table className="w-full min-w-[520px] text-left text-sm">
                <thead>
                  <tr className="border-b border-ink/10 text-xs font-semibold uppercase tracking-[0.1em] text-body">
                    <th className="pb-2 pr-4">Line item</th>
                    <th className="pb-2 pr-4">Qty</th>
                    <th className="pb-2 pr-4">Unit price</th>
                    <th className="pb-2">Amount</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-ink/10">
                  {extraction.line_items.map((item, index) => (
                    <tr key={`${item.description}-${index}`}>
                      <td className="py-2 pr-4 text-ink">{item.description}</td>
                      <td className="py-2 pr-4 text-body">{item.quantity ?? "—"}</td>
                      <td className="py-2 pr-4 text-body">{item.unit_price ?? "—"}</td>
                      <td className="py-2 text-body">{item.amount ?? "—"}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : null}
        </Card>
      ) : null}

      {extraction ? (
        <Card padding="lg">
          <CardHeader
            icon={<Link2 className="h-5 w-5" />}
            title="3 · Create a payment proposal"
            description="Adjust any field, check the proposal against your on-chain policy, then submit it for your approval. AI proposals always start as Pending approval."
          />

          <div className="mt-6 space-y-4">
            <Alert tone="warning" title="AI never auto-pays">
              Extracted values are only a suggestion. Confirm the recipient address, amount and description yourself.
              The proposal is evaluated against your on-chain policy and requires your explicit approval and wallet
              signature before any funds move.
            </Alert>

            {!hasTreasury ? (
              <Alert tone="info">
                Create a treasury first to preview and submit payment proposals.{" "}
                <Link href="/treasury" className="font-semibold underline underline-offset-4">
                  Go to Treasury
                </Link>
              </Alert>
            ) : null}

            <div className="grid gap-4 sm:grid-cols-2">
              <Field
                label="Recipient Stellar address"
                htmlFor="ai-recipient"
                hint="Must be a valid Stellar account (G…) or contract (C…) address. Never guess this from an invoice."
                className="sm:col-span-2"
              >
                <Input
                  id="ai-recipient"
                  className="font-mono text-sm"
                  placeholder="G…"
                  value={recipient}
                  onChange={(event) => { setRecipient(event.target.value); setPreview(null); }}
                />
              </Field>
              <Field
                label={`Amount (${assetCode})`}
                htmlFor="ai-amount"
                hint={amountNote ?? "Enter the amount in treasury asset units, up to 7 decimal places."}
              >
                <Input
                  id="ai-amount"
                  inputMode="decimal"
                  placeholder="0.00"
                  value={amount}
                  onChange={(event) => { setAmount(event.target.value); setPreview(null); }}
                />
              </Field>
              <Field
                label="Invoice reference"
                htmlFor="ai-invoice-ref"
                optional
                hint="Stored with the proposal for reconciliation. Maximum 120 characters."
              >
                <Input
                  id="ai-invoice-ref"
                  placeholder="INV-1042"
                  value={invoiceReference}
                  onChange={(event) => setInvoiceReference(event.target.value)}
                />
              </Field>
              <Field
                label="Description"
                htmlFor="ai-description"
                hint="Shown on-chain with the payment. Up to 140 bytes."
                className="sm:col-span-2"
              >
                <Input
                  id="ai-description"
                  placeholder="Invoice payment"
                  value={description}
                  onChange={(event) => setDescription(event.target.value)}
                />
              </Field>
            </div>

            {previewError ? (
              <Alert tone="error" title="Policy check failed">
                {previewError}
              </Alert>
            ) : null}

            {preview ? (
              <div className="rounded-lg bg-canvas-soft p-4">
                <div className="flex flex-wrap items-center gap-2">
                  <Badge tone={preview.allowed ? "positive" : "negative"}>
                    {preview.allowed ? "Allowed by policy" : "Blocked by policy"}
                  </Badge>
                  <Badge tone={preview.requiresOwnerApproval ? "warning" : "neutral"}>
                    {preview.requiresOwnerApproval ? "Owner approval required" : "Below approval threshold"}
                  </Badge>
                  <Badge tone="dark">AI proposals always need approval</Badge>
                </div>
                <div className="mt-3 space-y-1 text-sm leading-5 text-body">
                  <p>
                    Remaining today: <span className="font-semibold text-ink">{formatAmount(preview.remainingTodayStroops)} {assetCode}</span>{" "}
                    · Hour UTC: <span className="font-semibold text-ink">{preview.hourUtc}</span>
                  </p>
                  {preview.violations.length > 0 ? (
                    <ul className="list-disc space-y-1 pl-5 text-negative-darkest">
                      {preview.violations.map((violation) => (
                        <li key={violation.code}>{violation.message}</li>
                      ))}
                    </ul>
                  ) : null}
                </div>
              </div>
            ) : null}

            {createError ? (
              <Alert tone="error" title="Could not create proposal">
                {createError}
              </Alert>
            ) : null}

            {created ? (
              <Alert tone="success" title={created.idempotent ? "Existing proposal returned" : "Payment proposal created"}>
                <p>
                  {formatAmount(created.payment.amountStroops)} {created.payment.assetCode} to{" "}
                  <span className="font-mono">{shortenAddress(created.payment.recipient, 6, 6)}</span> is{" "}
                  <strong>{created.payment.status === "PENDING_APPROVAL" ? "pending your approval" : created.payment.status}</strong>.
                  Nothing has been sent on-chain yet.
                </p>
                <p className="mt-2">
                  <Link href="/payments" className={buttonClasses("primary", "sm")}>
                    Review & approve in Payment Executions
                  </Link>
                </p>
              </Alert>
            ) : null}

            <div className="flex flex-col-reverse gap-3 border-t border-ink/10 pt-5 sm:flex-row sm:justify-end">
              <Button
                variant="secondary"
                onClick={handlePreview}
                loading={previewing}
                disabled={!hasTreasury || recipient.trim().length === 0 || amount.trim().length === 0 || creating}
              >
                {!previewing ? <RefreshCw className="h-4 w-4" aria-hidden="true" /> : null}
                Check against policy
              </Button>
              <Button
                onClick={handleCreate}
                loading={creating}
                disabled={
                  !hasTreasury ||
                  recipient.trim().length === 0 ||
                  amount.trim().length === 0 ||
                  description.trim().length === 0 ||
                  previewing
                }
              >
                {!creating ? <CheckCircle2 className="h-4 w-4" aria-hidden="true" /> : null}
                Create AI payment proposal
              </Button>
            </div>
          </div>
        </Card>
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
