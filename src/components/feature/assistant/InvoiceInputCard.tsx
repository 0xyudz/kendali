"use client";

import { FileText, Sparkles, Upload } from "lucide-react";
import { useState } from "react";
import { Alert } from "@/components/ui/Alert";
import { Badge } from "@/components/ui/Badge";
import { Button } from "@/components/ui/Button";
import { Card, CardHeader } from "@/components/ui/Card";
import { Field, Textarea } from "@/components/ui/Field";
import { apiFetch, ApiError, errorMessage } from "@/lib/api";
import type { AiExtractionResponseDTO } from "@/lib/dto";

const MAX_FILE_BYTES = 10 * 1024 * 1024;
const MAX_TEXT_CHARS = 50_000;
const ACCEPTED_FILES = ".png,.jpg,.jpeg,.webp,.pdf,image/png,image/jpeg,image/webp,application/pdf";

interface InvoiceInputCardProps {
  /** Extraction is disabled entirely until a real provider is configured. */
  aiReady: boolean;
  /** Model name reported by the server config, shown as a badge. */
  aiModel: string | null;
  /** Called when a new extraction starts, so stale results can be hidden. */
  onExtractStart: () => void;
  /** Receives the validated extraction; the page owns the result. */
  onExtracted: (result: AiExtractionResponseDTO) => void;
}

/**
 * Step 1: collect the invoice as an uploaded file or pasted text and ask the
 * server to extract structured fields. The invoice is untrusted input — it is
 * sent as data and never interpreted as instructions.
 */
export function InvoiceInputCard({ aiReady, aiModel, onExtractStart, onExtracted }: InvoiceInputCardProps) {
  const [mode, setMode] = useState<"file" | "text">("file");
  const [file, setFile] = useState<File | null>(null);
  const [text, setText] = useState("");
  const [extracting, setExtracting] = useState(false);
  const [extractError, setExtractError] = useState<string | null>(null);
  const [extractErrorCode, setExtractErrorCode] = useState<string | null>(null);

  async function handleExtract() {
    setExtractError(null);
    setExtractErrorCode(null);
    onExtractStart();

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
      onExtracted(response);
    } catch (error) {
      if (error instanceof ApiError) setExtractErrorCode(error.code);
      setExtractError(errorMessage(error));
    } finally {
      setExtracting(false);
    }
  }

  return (
    <Card padding="lg">
      <CardHeader
        icon={<Sparkles className="h-5 w-5" />}
        title="1 · Provide the invoice"
        description="Upload an image or PDF (max 10 MB), or paste the invoice text. Invoice content is treated as untrusted data by the extraction model."
        action={
          aiReady && aiModel ? (
            <Badge tone="outline" className="hidden sm:inline-flex">
              {aiModel}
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
            ? `Extraction uses ${aiModel ?? "the configured free model"} via OpenRouter and returns validated structured data. The model actually used is shown with the result. Nothing is submitted on-chain.`
            : "Extraction is disabled until the AI provider is configured."}
        </p>
        <Button onClick={handleExtract} loading={extracting} disabled={!aiReady} className="shrink-0">
          <Sparkles className="h-4 w-4" aria-hidden="true" />
          Extract invoice data
        </Button>
      </div>
    </Card>
  );
}
