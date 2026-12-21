import {
  AiProviderError,
  type AiInputPart,
  type AiProvider,
  type AiProviderErrorKind,
  type AiProviderErrorOptions,
  type AiStructuredRequest,
  type AiStructuredResult,
} from "./provider";

const OPENROUTER_TITLE = "Kendali";
// Reasoning is disabled by default (see buildPayload), so a normal extraction
// finishes in a few seconds. Pinned models with mandatory reasoning still run
// with their own budget and can take 30-60s before emitting the JSON answer.
const DEFAULT_TIMEOUT_MS = 90_000;
const MAX_PROVIDER_MESSAGE_CHARS = 200;
const MAX_RETRY_AFTER_SECONDS = 86_400;

export interface OpenRouterProviderOptions {
  apiKey: string;
  baseUrl: string;
  model: string;
  /** Public app URL sent as OpenRouter's optional attribution header. Never a secret. */
  appUrl?: string;
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
}

interface OpenRouterErrorInfo {
  code?: string | number;
  message?: string;
  errorType?: string;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isTimeoutError(error: unknown): boolean {
  if (typeof error !== "object" || error === null || !("name" in error)) return false;
  const name = (error as { name?: unknown }).name;
  return name === "TimeoutError" || name === "AbortError";
}

function sanitizeProviderMessage(message: string | undefined): string | undefined {
  if (!message) return undefined;
  const cleaned = message
    .replace(/[\u0000-\u001f\u007f]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  if (cleaned.length === 0) return undefined;
  return cleaned.length > MAX_PROVIDER_MESSAGE_CHARS
    ? `${cleaned.slice(0, MAX_PROVIDER_MESSAGE_CHARS)}…`
    : cleaned;
}

function parseRetryAfterSeconds(headers: Headers, now = Date.now()): number | undefined {
  const retryAfter = headers.get("retry-after");
  if (retryAfter) {
    const seconds = Number(retryAfter);
    if (Number.isFinite(seconds) && seconds > 0) {
      return Math.min(Math.ceil(seconds), MAX_RETRY_AFTER_SECONDS);
    }
    const dateMs = Date.parse(retryAfter);
    if (Number.isFinite(dateMs)) {
      const delta = Math.ceil((dateMs - now) / 1000);
      if (delta > 0) return Math.min(delta, MAX_RETRY_AFTER_SECONDS);
    }
  }
  // Free-model 429 responses carry X-RateLimit-Reset (milliseconds since Unix epoch).
  const reset = headers.get("x-ratelimit-reset");
  if (reset) {
    const resetMs = Number(reset);
    if (Number.isFinite(resetMs) && resetMs > 0) {
      const delta = Math.ceil((resetMs - now) / 1000);
      if (delta > 0) return Math.min(delta, MAX_RETRY_AFTER_SECONDS);
    }
  }
  return undefined;
}

function extractErrorInfo(record: Record<string, unknown> | null): OpenRouterErrorInfo {
  if (!record) return {};
  const errorObj = isRecord(record.error) ? record.error : null;
  const metadata = errorObj && isRecord(errorObj.metadata) ? errorObj.metadata : null;
  const code =
    errorObj && (typeof errorObj.code === "number" || typeof errorObj.code === "string")
      ? errorObj.code
      : undefined;
  const message =
    errorObj && typeof errorObj.message === "string"
      ? errorObj.message
      : typeof record.message === "string"
        ? record.message
        : undefined;
  const errorType =
    typeof record.error_type === "string"
      ? record.error_type
      : errorObj && typeof errorObj.error_type === "string"
        ? errorObj.error_type
        : metadata && typeof metadata.error_type === "string"
          ? metadata.error_type
          : undefined;
  return { code, message, errorType };
}

function classifyRequestProblem(message: string): AiProviderErrorKind {
  if (
    /not a valid model|invalid model|unknown model|model.*(?:not found|does not exist|unknown|invalid)/.test(message)
  ) {
    return "invalid_model";
  }
  if (
    /structured outputs?|json_schema|json schema|response_format|require_parameters|does not support|not supported|unsupported|no endpoints found that support|capabilit/.test(
      message,
    )
  ) {
    return "unsupported_capability";
  }
  if (/image|vision|file|pdf|too large|too small|context length|token limit|payload|max_tokens/.test(message)) {
    return "unsupported_input";
  }
  return "invalid_request";
}

function classifyNotFound(message: string): AiProviderErrorKind {
  if (/not a valid model|invalid model|unknown model|model.*(?:not found|does not exist|unknown|invalid)/.test(message)) {
    return "invalid_model";
  }
  if (/no endpoints found that support|structured outputs?|json_schema|response_format|require_parameters|does not support|capabilit/.test(message)) {
    return "unsupported_capability";
  }
  return "model_unavailable";
}

function classifyProviderError(httpStatus: number | undefined, info: OpenRouterErrorInfo): AiProviderErrorKind {
  const typed = (info.errorType ?? (typeof info.code === "string" ? info.code : "")).toLowerCase();
  const message = (info.message ?? "").toLowerCase();
  const haystack = `${typed} ${message}`;

  // OpenRouter's canonical error_type values are stable across API skins.
  switch (typed) {
    case "authentication":
    case "invalid_api_key":
      return "authentication";
    case "payment_required":
      return "payment_required";
    case "permission_denied":
      return "permission_denied";
    case "rate_limit_exceeded":
      return "rate_limited";
    case "provider_overloaded":
      return "overloaded";
    case "provider_unavailable":
      return "provider_unavailable";
    case "timeout":
      return "timeout";
    case "content_policy_violation":
    case "refusal":
    case "image_content_policy_violation":
      return "content_policy";
    case "not_found":
      return classifyNotFound(message);
    case "invalid_image":
    case "image_too_large":
    case "image_too_small":
    case "unsupported_image_format":
    case "payload_too_large":
    case "context_length_exceeded":
    case "string_too_long":
    case "token_limit_exceeded":
      return "unsupported_input";
    case "max_tokens_exceeded":
      return "incomplete";
    case "invalid_request":
    case "invalid_prompt":
    case "unprocessable":
      return classifyRequestProblem(message);
    case "server":
    case "server_error":
    case "unmapped":
      return "provider_error";
    default:
      break;
  }

  if (httpStatus === 401) return "authentication";
  if (httpStatus === 402) return "payment_required";
  if (httpStatus === 403) {
    if (/content policy|moderation|prompt injection|guardrail|refus|flagged|blocked/.test(haystack)) {
      return "content_policy";
    }
    return "permission_denied";
  }
  if (httpStatus === 404) return classifyNotFound(message);
  if (httpStatus === 408) return "timeout";
  if (httpStatus === 413) return "unsupported_input";
  if (httpStatus === 429) return "rate_limited";
  if (httpStatus === 400 || httpStatus === 422) return classifyRequestProblem(message);
  if (httpStatus === 503) return "overloaded";
  if (httpStatus === 502) return "provider_unavailable";
  if (httpStatus === 504) return "timeout";
  if (httpStatus && httpStatus >= 500) return "provider_error";

  // Errors embedded in an HTTP 200 body without a typed error_type.
  if (/rate limit|too many requests/.test(message)) return "rate_limited";
  if (/overload|no available|no endpoints/.test(message)) return "overloaded";
  if (/timed? ?out|timeout/.test(message)) return "timeout";
  if (/invalid (api )?key|credential|unauthori[sz]ed/.test(message)) return "authentication";
  if (/insufficient credit|payment required/.test(message)) return "payment_required";
  return "provider_error";
}

/**
 * OpenRouter wraps upstream failures in `error.metadata.raw` (a JSON string)
 * and names the upstream provider in `error.metadata.provider_name`. Both are
 * safe diagnostics (no prompt or invoice content) and make free-tier outages
 * distinguishable in server logs.
 */
function extractUpstreamDetail(record: Record<string, unknown> | null): string | undefined {
  if (!record) return undefined;
  const errorObj = isRecord(record.error) ? record.error : null;
  const metadata = errorObj && isRecord(errorObj.metadata) ? errorObj.metadata : null;
  if (!metadata) return undefined;
  const providerName =
    typeof metadata.provider_name === "string" && metadata.provider_name.trim().length > 0
      ? metadata.provider_name.trim()
      : undefined;
  let rawMessage: string | undefined;
  if (typeof metadata.raw === "string") {
    try {
      const rawParsed: unknown = JSON.parse(metadata.raw);
      if (isRecord(rawParsed) && isRecord(rawParsed.error) && typeof rawParsed.error.message === "string") {
        rawMessage = rawParsed.error.message;
      }
    } catch {
      // `raw` is not always JSON; fall through to the generic message.
    }
  }
  if (!rawMessage) return providerName;
  return providerName ? `${providerName}: ${rawMessage}` : rawMessage;
}

function extractOutputText(record: Record<string, unknown>): string | null {
  if (typeof record.output_text === "string" && record.output_text.trim().length > 0) {
    return record.output_text;
  }
  const output = record.output;
  if (!Array.isArray(output)) return null;
  const parts: string[] = [];
  for (const item of output) {
    if (!isRecord(item) || item.type !== "message" || !Array.isArray(item.content)) continue;
    for (const part of item.content) {
      if (isRecord(part) && part.type === "output_text" && typeof part.text === "string") {
        parts.push(part.text);
      }
    }
  }
  const text = parts.join("");
  return text.trim().length > 0 ? text : null;
}

function toOpenRouterContent(part: AiInputPart): Record<string, unknown> {
  switch (part.type) {
    case "text":
      return { type: "input_text", text: part.text };
    case "image":
      return { type: "input_image", image_url: part.dataUrl };
    case "file":
      return { type: "input_file", filename: part.filename, file_data: part.dataUrl };
  }
}

/**
 * OpenRouter provider using the stateless Responses API.
 *
 * Requests never set `store: true` or `previous_response_id` (OpenRouter rejects
 * them), always require providers that support every requested parameter
 * (structured outputs, image input), and send PDFs through the free
 * `cloudflare-ai` parser so OCR can never silently fall back to the paid
 * `mistral-ocr` engine.
 */
export class OpenRouterProvider implements AiProvider {
  readonly id = "openrouter";

  private readonly apiKey: string;
  private readonly baseUrl: string;
  private readonly model: string;
  private readonly appUrl?: string;
  private readonly fetchImpl: typeof fetch;
  private readonly timeoutMs: number;

  constructor(options: OpenRouterProviderOptions) {
    this.apiKey = options.apiKey;
    this.baseUrl = options.baseUrl.replace(/\/+$/, "");
    this.model = options.model;
    this.appUrl = options.appUrl;
    this.fetchImpl = options.fetchImpl ?? fetch;
    this.timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  }

  private fail(
    kind: AiProviderErrorKind,
    message: string,
    options: AiProviderErrorOptions = {},
  ): AiProviderError {
    return new AiProviderError(kind, message, { ...options, requestedModel: this.model });
  }

  private buildPayload(
    request: AiStructuredRequest,
    includeReasoning: boolean,
  ): Record<string, unknown> {
    const content = request.userParts.map(toOpenRouterContent);
    const includesFile = request.userParts.some((part) => part.type === "file");
    const payload: Record<string, unknown> = {
      model: this.model,
      instructions: request.system,
      input: [{ role: "user", content }],
      text: {
        format: {
          type: "json_schema",
          name: request.schemaName,
          strict: true,
          schema: request.jsonSchema,
        },
      },
      max_output_tokens: request.maxOutputTokens,
      // Never route to an endpoint that would silently drop json_schema or image input.
      provider: { require_parameters: true },
    };
    if (includeReasoning) {
      // Invoice extraction is a transcription task: reasoning tokens only add
      // latency (live tests: 5s without vs 42-50s with reasoning) and can
      // exhaust max_output_tokens. Models that require reasoning reject this
      // with HTTP 400; generateStructured then retries once without the field.
      payload.reasoning = { enabled: false };
    }
    if (includesFile) {
      payload.plugins = [{ id: "file-parser", pdf: { engine: "cloudflare-ai" } }];
    }
    return payload;
  }

  private async send(payload: Record<string, unknown>): Promise<{
    response: Response;
    rawText: string;
    record: Record<string, unknown> | null;
    parsedBody: boolean;
    info: OpenRouterErrorInfo;
    retryAfterSeconds: number | undefined;
  }> {
    const headers: Record<string, string> = {
      Authorization: `Bearer ${this.apiKey}`,
      "Content-Type": "application/json",
      "X-OpenRouter-Title": OPENROUTER_TITLE,
    };
    if (this.appUrl) headers["HTTP-Referer"] = this.appUrl;

    let response: Response;
    try {
      response = await this.fetchImpl(`${this.baseUrl}/responses`, {
        method: "POST",
        headers,
        body: JSON.stringify(payload),
        signal: AbortSignal.timeout(this.timeoutMs),
        cache: "no-store",
      });
    } catch (error) {
      if (isTimeoutError(error)) {
        throw this.fail("timeout", "OpenRouter request timed out.");
      }
      throw this.fail("network", "Could not reach OpenRouter.", {
        providerMessage: sanitizeProviderMessage(error instanceof Error ? error.message : undefined),
      });
    }

    let rawText: string;
    try {
      rawText = await response.text();
    } catch (error) {
      if (isTimeoutError(error)) {
        throw this.fail("timeout", "OpenRouter request timed out while reading the response.");
      }
      throw this.fail("network", "The OpenRouter response stream was interrupted.");
    }

    let data: unknown = null;
    let parsedBody = false;
    if (rawText.trim().length > 0) {
      try {
        data = JSON.parse(rawText);
        parsedBody = true;
      } catch {
        parsedBody = false;
      }
    }
    const record = isRecord(data) ? data : null;
    return {
      response,
      rawText,
      record,
      parsedBody,
      info: extractErrorInfo(record),
      retryAfterSeconds: parseRetryAfterSeconds(response.headers),
    };
  }

  async generateStructured(request: AiStructuredRequest): Promise<AiStructuredResult> {
    let result = await this.send(this.buildPayload(request, true));

    // Some free models (for example z-ai/glm-5.3:free) mandate reasoning and
    // reject `reasoning.enabled: false` with HTTP 400. Retry once with the same
    // model and schema but no reasoning override instead of failing the request.
    if (
      !result.response.ok &&
      result.response.status === 400 &&
      /reasoning/i.test(result.info.message ?? "")
    ) {
      result = await this.send(this.buildPayload(request, false));
    }

    const { response, rawText, record, parsedBody, info, retryAfterSeconds } = result;
    const upstreamDetail = extractUpstreamDetail(record);

    if (!response.ok) {
      const kind = classifyProviderError(response.status, info);
      const message = info.message ?? `OpenRouter returned HTTP ${response.status}.`;
      throw this.fail(kind, message, {
        httpStatus: response.status,
        providerErrorType: info.errorType,
        providerMessage: sanitizeProviderMessage(
          upstreamDetail ? `${message} (${upstreamDetail})` : message || rawText,
        ),
        retryAfterSeconds,
      });
    }

    if (!parsedBody || !record) {
      throw this.fail("invalid_response", "OpenRouter returned an unreadable response.", {
        httpStatus: response.status,
      });
    }

    // OpenRouter can report provider failures inside a 200 body.
    if (record.error != null || record.status === "failed") {
      const kind = classifyProviderError(undefined, info);
      const message = info.message ?? "OpenRouter reported an error.";
      throw this.fail(kind, message, {
        providerErrorType: info.errorType,
        providerMessage: sanitizeProviderMessage(
          upstreamDetail ? `${message} (${upstreamDetail})` : message,
        ),
        retryAfterSeconds,
      });
    }

    if (record.status === "incomplete" || (typeof record.status === "string" && record.status !== "completed" && record.status !== "in_progress")) {
      const details = isRecord(record.incomplete_details) ? record.incomplete_details : null;
      const reason = typeof details?.reason === "string" ? details.reason : undefined;
      if (reason === "content_filter") {
        throw this.fail("content_policy", "OpenRouter stopped the response due to a content filter.", {
          providerErrorType: reason,
        });
      }
      throw this.fail("incomplete", `OpenRouter stopped before finishing (${reason ?? "incomplete"}).`, {
        providerErrorType: reason,
      });
    }

    const outputText = extractOutputText(record);
    if (!outputText) {
      throw this.fail("empty_response", "OpenRouter returned an empty response.");
    }

    let parsedOutput: unknown;
    try {
      parsedOutput = JSON.parse(outputText);
    } catch {
      // Do not attach the model output to the error: it may contain invoice data.
      throw this.fail("invalid_output", "OpenRouter returned output that was not valid JSON.");
    }

    const actualModel =
      typeof record.model === "string" && record.model.trim().length > 0 ? record.model.trim() : this.model;
    return { data: parsedOutput, text: outputText, model: actualModel };
  }
}

export function createOpenRouterProvider(options: OpenRouterProviderOptions): OpenRouterProvider {
  return new OpenRouterProvider(options);
}
