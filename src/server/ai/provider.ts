/**
 * Provider-agnostic boundary for the AI Payment Assistant.
 *
 * Invoice extraction business logic depends only on this interface, never on
 * OpenRouter wire formats. Providers return parsed JSON; schema validation and
 * any financial side effects stay in Kendali's server services.
 */

export type AiInputPart =
  | { type: "text"; text: string }
  | { type: "image"; dataUrl: string }
  | { type: "file"; dataUrl: string; filename: string; mediaType: string };

export interface AiStructuredRequest {
  system: string;
  userParts: AiInputPart[];
  schemaName: string;
  jsonSchema: Record<string, unknown>;
  maxOutputTokens: number;
}

export interface AiStructuredResult {
  /** Parsed JSON value returned by the model (not yet schema-validated). */
  data: unknown;
  /** Raw text returned by the model. */
  text: string;
  /** Actual model identifier that served the request. */
  model: string;
}

export interface AiProvider {
  readonly id: string;
  generateStructured(request: AiStructuredRequest): Promise<AiStructuredResult>;
}

export type AiProviderErrorKind =
  | "authentication"
  | "payment_required"
  | "permission_denied"
  | "rate_limited"
  | "overloaded"
  | "provider_unavailable"
  | "model_unavailable"
  | "invalid_model"
  | "unsupported_capability"
  | "unsupported_input"
  | "content_policy"
  | "invalid_request"
  | "timeout"
  | "network"
  | "invalid_response"
  | "invalid_output"
  | "empty_response"
  | "incomplete"
  | "provider_error";

export interface AiProviderErrorOptions {
  httpStatus?: number;
  providerErrorType?: string;
  /** Sanitized technical detail from the provider error body (never invoice content or keys). */
  providerMessage?: string;
  retryAfterSeconds?: number;
  requestedModel?: string;
}

export class AiProviderError extends Error {
  readonly kind: AiProviderErrorKind;
  readonly httpStatus?: number;
  readonly providerErrorType?: string;
  readonly providerMessage?: string;
  readonly retryAfterSeconds?: number;
  readonly requestedModel?: string;

  constructor(kind: AiProviderErrorKind, message: string, options: AiProviderErrorOptions = {}) {
    super(message);
    this.name = "AiProviderError";
    this.kind = kind;
    this.httpStatus = options.httpStatus;
    this.providerErrorType = options.providerErrorType;
    this.providerMessage = options.providerMessage;
    this.retryAfterSeconds = options.retryAfterSeconds;
    this.requestedModel = options.requestedModel;
  }
}
