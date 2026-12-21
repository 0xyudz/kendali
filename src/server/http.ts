import { NextResponse, type NextRequest } from "next/server";
import { ZodError, type ZodTypeAny, type z } from "zod";
import { Prisma } from "@prisma/client";
import { DomainError } from "@/domain/errors";
import { ConfigError, getConfig } from "./config";

export class AppError extends Error {
  readonly status: number;
  readonly code: string;
  readonly details?: unknown;
  readonly retryAfterSeconds?: number;

  constructor(
    status: number,
    code: string,
    message: string,
    options: { details?: unknown; retryAfterSeconds?: number } = {},
  ) {
    super(message);
    this.name = "AppError";
    this.status = status;
    this.code = code;
    this.details = options.details;
    this.retryAfterSeconds = options.retryAfterSeconds;
  }
}

export function badRequest(code: string, message: string, details?: unknown): AppError {
  return new AppError(400, code, message, { details });
}

export function unauthorized(code = "AUTH_REQUIRED", message = "Sign in with your Stellar wallet to continue."): AppError {
  return new AppError(401, code, message);
}

export function forbidden(code: string, message: string): AppError {
  return new AppError(403, code, message);
}

export function notFound(code: string, message: string): AppError {
  return new AppError(404, code, message);
}

export function conflict(code: string, message: string, details?: unknown): AppError {
  return new AppError(409, code, message, { details });
}

export function unprocessable(code: string, message: string, details?: unknown): AppError {
  return new AppError(422, code, message, { details });
}

export function serviceUnavailable(code: string, message: string, details?: unknown): AppError {
  return new AppError(503, code, message, { details });
}

export function ok<T>(data: T, status = 200): NextResponse {
  return NextResponse.json(data, {
    status,
    headers: { "Cache-Control": "no-store" },
  });
}

function errorPayload(
  status: number,
  code: string,
  message: string,
  details?: unknown,
  retryAfterSeconds?: number,
): NextResponse {
  const headers: Record<string, string> = { "Cache-Control": "no-store" };
  if (retryAfterSeconds) headers["Retry-After"] = String(retryAfterSeconds);
  return NextResponse.json(
    { error: { code, message, ...(details === undefined ? {} : { details }) } },
    { status, headers },
  );
}

export function toErrorResponse(error: unknown): NextResponse {
  if (error instanceof AppError) {
    return errorPayload(error.status, error.code, error.message, error.details, error.retryAfterSeconds);
  }
  if (error instanceof ConfigError) {
    console.error("[kendali] configuration error:", error.issues);
    return errorPayload(503, "CONFIGURATION_ERROR", "The server is missing required configuration.", {
      issues: error.issues,
    });
  }
  if (error instanceof DomainError) {
    return errorPayload(422, error.code, error.message);
  }
  if (error instanceof ZodError) {
    return errorPayload(400, "VALIDATION_ERROR", firstZodMessage(error), {
      issues: error.issues.map((issue) => ({
        path: issue.path.join("."),
        message: issue.message,
      })),
    });
  }
  if (error instanceof Prisma.PrismaClientKnownRequestError) {
    if (error.code === "P2002") {
      return errorPayload(409, "CONFLICT", "A record with these details already exists.");
    }
    if (error.code === "P2025") {
      return errorPayload(404, "NOT_FOUND", "The requested record was not found.");
    }
  }
  console.error("[kendali] unhandled API error:", error);
  return errorPayload(500, "INTERNAL_ERROR", "An unexpected server error occurred.");
}

export async function handle(fn: () => Promise<Response>): Promise<Response> {
  try {
    return await fn();
  } catch (error) {
    return toErrorResponse(error);
  }
}

function firstZodMessage(error: ZodError): string {
  const issue = error.issues[0];
  if (!issue) return "The request is invalid.";
  const path = issue.path.length > 0 ? `${issue.path.join(".")}: ` : "";
  return `${path}${issue.message}`;
}

export async function parseJson<S extends ZodTypeAny>(
  request: NextRequest,
  schema: S,
): Promise<z.infer<S>> {
  let raw: unknown;
  try {
    raw = await request.json();
  } catch {
    throw badRequest("INVALID_JSON", "Request body must be valid JSON.");
  }
  const parsed = schema.safeParse(raw);
  if (!parsed.success) {
    throw badRequest("VALIDATION_ERROR", firstZodMessage(parsed.error), {
      issues: parsed.error.issues.map((issue) => ({
        path: issue.path.join("."),
        message: issue.message,
      })),
    });
  }
  return parsed.data;
}

/**
 * Origins allowed to call cookie-authenticated mutation endpoints: the
 * configured APP_URL origin, plus the origin the request was actually
 * addressed to (Host header). The browser sets Origin itself and it cannot be
 * forged cross-site, so matching it against the host the request reached keeps
 * localhost, LAN addresses, and reverse-proxy hostnames working while
 * rejecting other sites.
 */
function allowedOrigins(request: NextRequest): Set<string> {
  const origins = new Set<string>([new URL(getConfig().appUrl).origin]);
  const forwardedHost = request.headers.get("x-forwarded-host")?.split(",")[0]?.trim();
  const host = forwardedHost || request.headers.get("host")?.trim();
  if (host) {
    const forwardedProto = request.headers.get("x-forwarded-proto")?.split(",")[0]?.trim();
    const protocol = forwardedProto ? `${forwardedProto}:` : request.nextUrl.protocol;
    origins.add(`${protocol}//${host}`);
  }
  return origins;
}

/**
 * CSRF defence-in-depth for cookie-authenticated mutation endpoints. Browser
 * requests must be same-origin with the host they reached. Non-browser API
 * clients (no Origin header) are allowed because session cookies are
 * SameSite=Lax and agent endpoints use bearer keys instead of cookies.
 */
export function requireSameOrigin(request: NextRequest): void {
  const method = request.method.toUpperCase();
  if (method === "GET" || method === "HEAD" || method === "OPTIONS") return;
  const origin = request.headers.get("origin");
  if (origin) {
    if (!allowedOrigins(request).has(origin)) {
      throw forbidden(
        "ORIGIN_NOT_ALLOWED",
        "This request did not originate from the Kendali application.",
      );
    }
    return;
  }
  const site = request.headers.get("sec-fetch-site");
  if (site && site !== "same-origin" && site !== "none") {
    throw forbidden("ORIGIN_NOT_ALLOWED", "Cross-site requests are not allowed.");
  }
}

const IPV4_PATTERN = /^(?:\d{1,3}\.){3}\d{1,3}$/;
const IPV6_PATTERN = /^[0-9a-fA-F:]+$/;

function normalizeIp(value: string | null | undefined): string | null {
  if (!value) return null;
  let candidate = value.trim();
  if (candidate.length === 0) return null;
  // Strip IPv4-mapped IPv6 prefix (::ffff:203.0.113.5) and any port suffix.
  if (candidate.startsWith("::ffff:")) candidate = candidate.slice("::ffff:".length);
  const bracketed = /^\[([^\]]+)\](?::\d+)?$/.exec(candidate);
  if (bracketed) candidate = bracketed[1];
  else if (IPV4_PATTERN.test(candidate) && candidate.includes(":")) {
    candidate = candidate.split(":")[0];
  }
  if (IPV4_PATTERN.test(candidate)) {
    return candidate.split(".").every((part) => Number(part) <= 255) ? candidate : null;
  }
  if (candidate.includes(":") && IPV6_PATTERN.test(candidate)) return candidate.toLowerCase();
  return null;
}

/**
 * Best-effort client address for rate limiting.
 *
 * Next.js fills `x-forwarded-for` from the socket address only when the header
 * is absent, so a client-supplied header can carry any value. Only the hop
 * closest to this server is trusted unless `TRUST_PROXY=true` explicitly
 * declares that a reverse proxy overwrites the header. Values are validated as
 * IP addresses so a forged header can never become an arbitrary cache key.
 */
export function clientIp(request: NextRequest): string {
  return clientIpFromHeaderValues(
    request.headers.get("x-forwarded-for"),
    request.headers.get("x-real-ip"),
  );
}

/**
 * Same logic as {@link clientIp}, for callers that only have a header lookup
 * (for example server components reading `next/headers`).
 */
export function clientIpFromHeaderValues(
  forwardedFor: string | null | undefined,
  realIpHeader?: string | null | undefined,
): string {
  if (forwardedFor) {
    const hops = forwardedFor
      .split(",")
      .map((hop) => normalizeIp(hop))
      .filter((hop): hop is string => hop !== null);
    if (hops.length > 0) {
      const chosen = getConfig().trustProxy ? hops[0] : hops[hops.length - 1];
      return chosen;
    }
  }
  const realIp = normalizeIp(realIpHeader);
  if (realIp) return realIp;
  return "unknown";
}
