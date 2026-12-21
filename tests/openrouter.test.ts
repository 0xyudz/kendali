import { afterEach, describe, expect, it, vi } from "vitest";
import {
  OpenRouterProvider,
  createOpenRouterProvider,
  type OpenRouterProviderOptions,
} from "@/server/ai/openrouter";
import {
  AiProviderError,
  type AiStructuredRequest,
} from "@/server/ai/provider";

const API_KEY = "sk-or-v1-secret-test-key";
const BASE_URL = "https://openrouter.ai/api/v1";
const APP_URL = "https://kendali.example";

const REQUEST: AiStructuredRequest = {
  system: "Extract invoice fields.",
  userParts: [{ type: "text", text: "Extract this invoice." }],
  schemaName: "invoice_extraction",
  jsonSchema: {
    type: "object",
    additionalProperties: false,
    required: ["total"],
    properties: { total: { type: ["string", "null"] } },
  },
  maxOutputTokens: 4096,
};

interface FetchCall {
  url: string;
  init: RequestInit;
}

function makeFetch(
  handler: (url: string, init: RequestInit) => Response | Promise<Response>,
): { impl: typeof fetch; calls: FetchCall[] } {
  const calls: FetchCall[] = [];
  const impl = (async (...args: Parameters<typeof fetch>) => {
    const [input, init] = args;
    const url =
      typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
    const resolvedInit = init ?? {};
    calls.push({ url, init: resolvedInit });
    return handler(url, resolvedInit);
  }) as typeof fetch;
  return { impl, calls };
}

function makeProvider(
  impl: typeof fetch,
  overrides: Partial<OpenRouterProviderOptions> = {},
): OpenRouterProvider {
  return createOpenRouterProvider({
    apiKey: API_KEY,
    baseUrl: `${BASE_URL}/`,
    model: "openrouter/free",
    appUrl: APP_URL,
    fetchImpl: impl,
    ...overrides,
  });
}

function jsonResponse(
  body: unknown,
  status = 200,
  headers: Record<string, string> = {},
): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json", ...headers },
  });
}

function completedBody(
  text: string,
  overrides: Record<string, unknown> = {},
): Record<string, unknown> {
  return {
    id: "resp_test",
    status: "completed",
    model: "nvidia/nemotron-3.5-super-vl:free",
    output: [
      { type: "message", role: "assistant", content: [{ type: "output_text", text }] },
    ],
    ...overrides,
  };
}

function parseBody(init: RequestInit): Record<string, any> {
  return JSON.parse(String(init.body)) as Record<string, any>;
}

function headersOf(init: RequestInit): Record<string, string> {
  return init.headers as Record<string, string>;
}

async function captureError(promise: Promise<unknown>): Promise<AiProviderError> {
  try {
    await promise;
  } catch (error) {
    expect(error).toBeInstanceOf(AiProviderError);
    return error as AiProviderError;
  }
  throw new Error("Expected the provider call to reject with AiProviderError");
}

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("OpenRouterProvider requests", () => {
  it("sends a stateless Responses API request and returns the actual model", async () => {
    const text = JSON.stringify({ total: "1250.50" });
    const { impl, calls } = makeFetch(() => jsonResponse(completedBody(text)));
    const provider = makeProvider(impl);

    expect(provider).toBeInstanceOf(OpenRouterProvider);
    expect(provider.id).toBe("openrouter");

    const result = await provider.generateStructured(REQUEST);

    expect(result).toEqual({
      data: { total: "1250.50" },
      text,
      model: "nvidia/nemotron-3.5-super-vl:free",
    });

    expect(calls).toHaveLength(1);
    const { url, init } = calls[0];
    expect(url).toBe("https://openrouter.ai/api/v1/responses");
    expect(init.method).toBe("POST");
    expect(init.cache).toBe("no-store");
    expect(init.signal).toBeInstanceOf(AbortSignal);

    const headers = headersOf(init);
    expect(headers.Authorization).toBe(`Bearer ${API_KEY}`);
    expect(headers["Content-Type"]).toBe("application/json");
    expect(headers["X-OpenRouter-Title"]).toBe("Kendali");
    expect(headers["HTTP-Referer"]).toBe(APP_URL);

    const body = parseBody(init);
    expect(body.model).toBe("openrouter/free");
    expect(body.instructions).toBe(REQUEST.system);
    expect(body.input).toEqual([
      { role: "user", content: [{ type: "input_text", text: "Extract this invoice." }] },
    ]);
    expect(body.text).toEqual({
      format: {
        type: "json_schema",
        name: "invoice_extraction",
        strict: true,
        schema: REQUEST.jsonSchema,
      },
    });
    expect(body.max_output_tokens).toBe(4096);
    expect(body.provider).toEqual({ require_parameters: true });
    expect(body.reasoning).toEqual({ enabled: false });
    expect(body).not.toHaveProperty("store");
    expect(body).not.toHaveProperty("previous_response_id");
    expect(body).not.toHaveProperty("stream");
    expect(body).not.toHaveProperty("plugins");
    expect(String(init.body)).not.toContain(API_KEY);
  });

  it("retries once without reasoning when the model mandates reasoning", async () => {
    const text = JSON.stringify({ total: "1250.50" });
    let call = 0;
    const { impl, calls } = makeFetch(() => {
      call += 1;
      if (call === 1) {
        return jsonResponse(
          {
            error: {
              code: 400,
              message: "Reasoning is mandatory for this endpoint and cannot be disabled.",
            },
          },
          400,
        );
      }
      return jsonResponse(completedBody(text));
    });

    const result = await makeProvider(impl).generateStructured(REQUEST);

    expect(result.data).toEqual({ total: "1250.50" });
    expect(calls).toHaveLength(2);
    const firstBody = parseBody(calls[0].init);
    const secondBody = parseBody(calls[1].init);
    expect(firstBody.reasoning).toEqual({ enabled: false });
    expect(secondBody).not.toHaveProperty("reasoning");
    // Everything else is identical: same model, schema, and token budget.
    expect(secondBody.model).toBe(firstBody.model);
    expect(secondBody.text).toEqual(firstBody.text);
    expect(secondBody.max_output_tokens).toBe(firstBody.max_output_tokens);
    expect(secondBody.provider).toEqual(firstBody.provider);
  });

  it("does not retry unrelated 400 errors", async () => {
    const { impl, calls } = makeFetch(() =>
      jsonResponse({ error: { code: 400, message: "Invalid image data" } }, 400),
    );

    const error = await captureError(makeProvider(impl).generateStructured(REQUEST));

    expect(calls).toHaveLength(1);
    expect(error.kind).toBe("unsupported_input");
    expect(error.httpStatus).toBe(400);
  });

  it("does not retry a reasoning 400 more than once", async () => {
    const { impl, calls } = makeFetch(() =>
      jsonResponse(
        { error: { code: 400, message: "Reasoning is mandatory for this endpoint." } },
        400,
      ),
    );

    const error = await captureError(makeProvider(impl).generateStructured(REQUEST));

    expect(calls).toHaveLength(2);
    expect(error.kind).toBe("invalid_request");
    expect(error.httpStatus).toBe(400);
  });

  it("attaches upstream provider detail from error.metadata to server-side diagnostics", async () => {
    const { impl } = makeFetch(() =>
      jsonResponse(
        {
          error: {
            code: 503,
            message: "Provider returned error",
            metadata: {
              provider_name: "Nvidia",
              raw: JSON.stringify({
                error: { message: "content safety screening is temporarily unavailable" },
              }),
            },
          },
        },
        503,
      ),
    );

    const error = await captureError(makeProvider(impl).generateStructured(REQUEST));

    expect(error.kind).toBe("overloaded");
    expect(error.providerMessage).toBe(
      "Provider returned error (Nvidia: content safety screening is temporarily unavailable)",
    );
  });

  it("uses output_text and falls back to the requested model when the response omits model", async () => {
    const text = JSON.stringify({ total: null });
    const { impl } = makeFetch(() => jsonResponse({ status: "completed", output_text: text }));

    const result = await makeProvider(impl).generateStructured(REQUEST);

    expect(result).toEqual({ data: { total: null }, text, model: "openrouter/free" });
  });

  it("joins multiple output_text parts and omits HTTP-Referer when no appUrl is set", async () => {
    const { impl, calls } = makeFetch(() =>
      jsonResponse(
        completedBody("", {
          output: [
            {
              type: "message",
              content: [
                { type: "output_text", text: '{"total":' },
                { type: "output_text", text: '"5.00"}' },
              ],
            },
          ],
        }),
      ),
    );

    const result = await makeProvider(impl, { appUrl: undefined }).generateStructured(REQUEST);

    expect(result.data).toEqual({ total: "5.00" });
    expect(result.text).toBe('{"total":"5.00"}');
    expect(headersOf(calls[0].init)).not.toHaveProperty("HTTP-Referer");
  });

  it("maps image inputs to input_image data URLs without PDF plugins", async () => {
    const { impl, calls } = makeFetch(() => jsonResponse(completedBody("{}")));

    await makeProvider(impl).generateStructured({
      ...REQUEST,
      userParts: [
        { type: "text", text: "Extract the attached invoice." },
        { type: "image", dataUrl: "data:image/png;base64,iVBORw0KGgo=" },
      ],
    });

    const body = parseBody(calls[0].init);
    expect(body.input[0].content).toEqual([
      { type: "input_text", text: "Extract the attached invoice." },
      { type: "input_image", image_url: "data:image/png;base64,iVBORw0KGgo=" },
    ]);
    expect(body).not.toHaveProperty("plugins");
  });

  it("maps PDF inputs to input_file and forces the free cloudflare-ai parser", async () => {
    const dataUrl = "data:application/pdf;base64,JVBERi0xLjc=";
    const { impl, calls } = makeFetch(() => jsonResponse(completedBody("{}")));

    await makeProvider(impl).generateStructured({
      ...REQUEST,
      userParts: [
        { type: "text", text: "Extract the attached invoice." },
        {
          type: "file",
          dataUrl,
          filename: "invoice.pdf",
          mediaType: "application/pdf",
        },
      ],
    });

    const body = parseBody(calls[0].init);
    expect(body.input[0].content[1]).toEqual({
      type: "input_file",
      filename: "invoice.pdf",
      file_data: dataUrl,
    });
    expect(body.plugins).toEqual([
      { id: "file-parser", pdf: { engine: "cloudflare-ai" } },
    ]);
  });
});

describe("OpenRouterProvider error classification", () => {
  it.each([
    {
      name: "401 authentication",
      status: 401,
      body: { error: { code: 401, message: "No auth credentials found" } },
      kind: "authentication",
    },
    {
      name: "402 insufficient credits",
      status: 402,
      body: { error: { code: 402, message: "Insufficient credits" } },
      kind: "payment_required",
    },
    {
      name: "503 overloaded",
      status: 503,
      body: { error: { code: 503, message: "Provider overloaded" } },
      kind: "overloaded",
    },
    {
      name: "502 provider unavailable",
      status: 502,
      body: { error: { code: 502, message: "Provider unavailable" } },
      kind: "provider_unavailable",
    },
    {
      name: "403 key permissions or budget",
      status: 403,
      body: { error: { code: 403, message: "Key budget limit reached" } },
      kind: "permission_denied",
    },
    {
      name: "403 prompt-injection guardrail",
      status: 403,
      body: { error: { code: 403, message: "Blocked by prompt injection guardrail" } },
      kind: "content_policy",
    },
    {
      name: "404 invalid model",
      status: 404,
      body: { error: { code: 404, message: "openai/gpt-4o is not a valid model ID" } },
      kind: "invalid_model",
    },
    {
      name: "404 no endpoint supporting structured outputs",
      status: 404,
      body: { error: { code: 404, message: "No endpoints found that support structured outputs" } },
      kind: "unsupported_capability",
    },
    {
      name: "404 no endpoints for the pinned free model",
      status: 404,
      body: { error: { code: 404, message: "No endpoints found for z-ai/glm-5.3:free" } },
      kind: "model_unavailable",
    },
    {
      name: "400 invalid_image",
      status: 400,
      body: { error: { code: 400, message: "Invalid image data" }, error_type: "invalid_image" },
      kind: "unsupported_input",
    },
    {
      name: "400 json_schema unsupported",
      status: 400,
      body: {
        error: { code: 400, message: "response_format json_schema is not supported for this model" },
      },
      kind: "unsupported_capability",
    },
    {
      name: "400 generic invalid request",
      status: 400,
      body: { error: { code: 400, message: "Missing required parameter" } },
      kind: "invalid_request",
    },
  ])("classifies $name", async ({ status, body, kind }) => {
    const { impl } = makeFetch(() => jsonResponse(body, status));

    const error = await captureError(makeProvider(impl).generateStructured(REQUEST));

    expect(error.kind).toBe(kind);
    expect(error.httpStatus).toBe(status);
    expect(error.requestedModel).toBe("openrouter/free");
    expect(error.message).not.toContain(API_KEY);
    expect(JSON.stringify({ ...error, message: error.message })).not.toContain(API_KEY);
  });

  it("captures Retry-After on 402 in-flight budget errors", async () => {
    const { impl } = makeFetch(() =>
      jsonResponse(
        {
          error: {
            code: 402,
            message: "In-flight budget exhausted",
            metadata: { limit_source: "openrouter_in_flight_budget" },
          },
        },
        402,
        { "Retry-After": "7" },
      ),
    );

    const error = await captureError(makeProvider(impl).generateStructured(REQUEST));

    expect(error.kind).toBe("payment_required");
    expect(error.httpStatus).toBe(402);
    expect(error.retryAfterSeconds).toBe(7);
  });

  it("captures Retry-After seconds on 429 responses", async () => {
    const { impl } = makeFetch(() =>
      jsonResponse(
        { error: { code: 429, message: "Rate limit exceeded" } },
        429,
        { "Retry-After": "12" },
      ),
    );

    const error = await captureError(makeProvider(impl).generateStructured(REQUEST));

    expect(error.kind).toBe("rate_limited");
    expect(error.retryAfterSeconds).toBe(12);
  });

  it("uses X-RateLimit-Reset epoch milliseconds on free-model 429 responses", async () => {
    const now = Date.UTC(2026, 11, 21, 10, 0, 0);
    vi.useFakeTimers();
    vi.setSystemTime(now);
    const { impl } = makeFetch(() =>
      jsonResponse(
        { error: { code: 429, message: "Rate limit exceeded: free-models-per-min" } },
        429,
        { "X-RateLimit-Reset": String(now + 45_000) },
      ),
    );

    const error = await captureError(makeProvider(impl).generateStructured(REQUEST));

    expect(error.kind).toBe("rate_limited");
    expect(error.httpStatus).toBe(429);
    expect(error.retryAfterSeconds).toBe(45);
  });

  it("parses an HTTP-date Retry-After header", async () => {
    const now = Date.UTC(2026, 11, 21, 10, 0, 0);
    vi.useFakeTimers();
    vi.setSystemTime(now);
    const { impl } = makeFetch(() =>
      jsonResponse(
        { error: { code: 429, message: "Too many requests" } },
        429,
        { "Retry-After": new Date(now + 90_000).toUTCString() },
      ),
    );

    const error = await captureError(makeProvider(impl).generateStructured(REQUEST));

    expect(error.kind).toBe("rate_limited");
    expect(error.retryAfterSeconds).toBe(90);
  });

  it.each([
    {
      name: "typed authentication error",
      body: {
        error: { code: 401, message: "Invalid API key" },
        error_type: "authentication",
      },
      kind: "authentication",
    },
    {
      name: "typed overload error",
      body: {
        status: "failed",
        error: { code: 503, message: "Upstream overloaded" },
        error_type: "provider_overloaded",
      },
      kind: "overloaded",
    },
    {
      name: "status failed without error_type",
      body: { status: "failed", error: { code: 500, message: "Upstream crashed" } },
      kind: "provider_error",
    },
  ])("classifies HTTP 200 embedded $name", async ({ body, kind }) => {
    const { impl } = makeFetch(() => jsonResponse(body));

    const error = await captureError(makeProvider(impl).generateStructured(REQUEST));

    expect(error.kind).toBe(kind);
    expect(error.httpStatus).toBeUndefined();
  });

  it("reports a timeout when the request exceeds the configured deadline", async () => {
    const hangingFetch = ((...args: Parameters<typeof fetch>) => {
      const init = args[1];
      return new Promise<Response>((_resolve, reject) => {
        const signal = init?.signal;
        if (!signal) {
          reject(new Error("Expected the provider to pass an AbortSignal"));
          return;
        }
        if (signal.aborted) {
          reject(signal.reason);
          return;
        }
        signal.addEventListener("abort", () => reject(signal.reason), { once: true });
      });
    }) as typeof fetch;

    const error = await captureError(
      makeProvider(hangingFetch, { timeoutMs: 20 }).generateStructured(REQUEST),
    );

    expect(error.kind).toBe("timeout");
    expect(error.httpStatus).toBeUndefined();
  });

  it("reports a timeout when reading the response body times out", async () => {
    const bodyTimeoutFetch = (async () => ({
      ok: true,
      status: 200,
      headers: new Headers(),
      text: async () => {
        throw new DOMException("The operation was aborted due to timeout", "TimeoutError");
      },
    })) as unknown as typeof fetch;

    const error = await captureError(
      makeProvider(bodyTimeoutFetch).generateStructured(REQUEST),
    );

    expect(error.kind).toBe("timeout");
  });

  it("classifies fetch failures as network errors without exposing the API key", async () => {
    const failingFetch = (async () => {
      throw new TypeError("fetch failed");
    }) as typeof fetch;

    const error = await captureError(makeProvider(failingFetch).generateStructured(REQUEST));

    expect(error.kind).toBe("network");
    expect(error.message).toBe("Could not reach OpenRouter.");
    expect(error.providerMessage).toBe("fetch failed");
    expect(JSON.stringify(error)).not.toContain(API_KEY);
  });

  it("rejects non-JSON 200 bodies as invalid_response", async () => {
    const { impl } = makeFetch(
      () =>
        new Response("<html>gateway</html>", {
          status: 200,
          headers: { "content-type": "text/html" },
        }),
    );

    const error = await captureError(makeProvider(impl).generateStructured(REQUEST));

    expect(error.kind).toBe("invalid_response");
    expect(error.httpStatus).toBe(200);
  });

  it("rejects JSON 200 bodies that are not objects as invalid_response", async () => {
    const { impl } = makeFetch(() => jsonResponse([]));

    const error = await captureError(makeProvider(impl).generateStructured(REQUEST));

    expect(error.kind).toBe("invalid_response");
  });

  it("reports empty output as empty_response", async () => {
    const { impl } = makeFetch(() =>
      jsonResponse({ status: "completed", model: "openrouter/free", output: [] }),
    );

    const error = await captureError(makeProvider(impl).generateStructured(REQUEST));

    expect(error.kind).toBe("empty_response");
  });

  it("rejects non-JSON model output without attaching the output text", async () => {
    const leaked = "Here is the invoice: ACME CORP total 999";
    const { impl } = makeFetch(() => jsonResponse(completedBody(leaked)));

    const error = await captureError(makeProvider(impl).generateStructured(REQUEST));

    expect(error.kind).toBe("invalid_output");
    expect(error.providerMessage).toBeUndefined();
    expect(error.message).not.toContain("ACME");
    expect(JSON.stringify(error)).not.toContain("ACME");
  });

  it("reports max_output_tokens truncation as incomplete", async () => {
    const { impl } = makeFetch(() =>
      jsonResponse({
        status: "incomplete",
        incomplete_details: { reason: "max_output_tokens" },
        output: [],
      }),
    );

    const error = await captureError(makeProvider(impl).generateStructured(REQUEST));

    expect(error.kind).toBe("incomplete");
    expect(error.providerErrorType).toBe("max_output_tokens");
  });

  it("reports content_filter truncation as content_policy", async () => {
    const { impl } = makeFetch(() =>
      jsonResponse({
        status: "incomplete",
        incomplete_details: { reason: "content_filter" },
        output: [],
      }),
    );

    const error = await captureError(makeProvider(impl).generateStructured(REQUEST));

    expect(error.kind).toBe("content_policy");
    expect(error.providerErrorType).toBe("content_filter");
  });

  it("sanitizes and truncates provider error messages", async () => {
    const longMessage = `line1\n\tline2 ${"x".repeat(400)}`;
    const { impl } = makeFetch(() =>
      jsonResponse({ error: { code: 500, message: longMessage } }, 500),
    );

    const error = await captureError(makeProvider(impl).generateStructured(REQUEST));

    expect(error.kind).toBe("provider_error");
    expect(error.providerMessage).toBeDefined();
    expect(error.providerMessage?.length).toBeLessThanOrEqual(201);
    expect(error.providerMessage).not.toMatch(/[\u0000-\u001f]/);
    expect(error.providerMessage?.startsWith("line1 line2 x")).toBe(true);
  });
});
