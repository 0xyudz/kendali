import type { NextRequest } from "next/server";
import { z } from "zod";
import { requireSession } from "@/server/auth";
import { getConfig } from "@/server/config";
import {
  AppError,
  badRequest,
  clientIp,
  handle,
  ok,
  parseJson,
  requireSameOrigin,
  serviceUnavailable,
} from "@/server/http";
import { enforceRateLimit } from "@/server/rate-limit";
import { extractInvoice, type InvoiceInput } from "@/server/services/ai-service";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const textSchema = z.object({
  text: z.string().trim().min(1, "Paste invoice text first.").max(60_000),
});

/** Mirrors `MAX_FILE_BYTES` in the AI service. */
const MAX_FILE_BYTES = 10 * 1024 * 1024;
/**
 * Multipart framing (boundary, part headers, filename) adds a few hundred
 * bytes. The cap rejects oversized uploads before the body is buffered, while
 * leaving room for legitimate 10 MB files; the exact byte limit is still
 * enforced after parsing.
 */
const MAX_UPLOAD_BYTES = MAX_FILE_BYTES + 64 * 1024;

const ALLOWED_MIME_TYPES = new Set([
  "image/png",
  "image/jpeg",
  "image/webp",
  "application/pdf",
]);

/**
 * Identifies the real file type from its leading bytes. The browser-supplied
 * `File.type` is attacker-controlled and can claim any MIME type, so the route
 * never trusts it when deciding what the AI provider will receive.
 */
function sniffMimeType(buffer: Buffer): string | null {
  if (buffer.length >= 8 && buffer.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) {
    return "image/png";
  }
  if (buffer.length >= 3 && buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) {
    return "image/jpeg";
  }
  if (
    buffer.length >= 12 &&
    buffer.subarray(0, 4).toString("ascii") === "RIFF" &&
    buffer.subarray(8, 12).toString("ascii") === "WEBP"
  ) {
    return "image/webp";
  }
  if (buffer.length >= 5 && buffer.subarray(0, 5).toString("ascii") === "%PDF-") {
    return "application/pdf";
  }
  return null;
}

function normalizeDeclaredType(value: string | undefined): string | null {
  if (!value) return null;
  const base = value.split(";")[0]?.trim().toLowerCase() ?? "";
  if (base.length === 0 || base === "application/octet-stream") return null;
  if (base === "image/jpg") return "image/jpeg";
  return base;
}

export async function POST(request: NextRequest) {
  return handle(async () => {
    requireSameOrigin(request);
    const session = await requireSession();
    const config = getConfig();
    if (!config.openrouter.apiKey) {
      throw serviceUnavailable(
        "AI_NOT_CONFIGURED",
        "The AI assistant is not configured. Set OPENROUTER_API_KEY on the server to enable invoice extraction.",
      );
    }

    await enforceRateLimit(`ai:user:${session.address}`, config.limits.aiPerHour, 60 * 60 * 1000);
    await enforceRateLimit(`ai:ip:${clientIp(request)}`, config.limits.aiPerHour * 3, 60 * 60 * 1000);

    const contentType = request.headers.get("content-type") ?? "";
    let input: InvoiceInput;

    if (contentType.toLowerCase().includes("multipart/form-data")) {
      const declaredLength = Number(request.headers.get("content-length") ?? "");
      if (Number.isFinite(declaredLength) && declaredLength > MAX_UPLOAD_BYTES) {
        throw new AppError(413, "FILE_TOO_LARGE", "Invoice files must be 10 MB or smaller.");
      }

      let form: FormData;
      try {
        form = await request.formData();
      } catch {
        throw badRequest("INVALID_FORM", "The uploaded form could not be read.");
      }
      const file = form.get("file");
      if (!file || typeof file === "string") {
        throw badRequest("FILE_REQUIRED", "Attach an invoice image or PDF file.");
      }
      const buffer = Buffer.from(await file.arrayBuffer());
      if (buffer.length > MAX_FILE_BYTES) {
        throw new AppError(413, "FILE_TOO_LARGE", "Invoice files must be 10 MB or smaller.");
      }

      const sniffed = sniffMimeType(buffer);
      if (!sniffed || !ALLOWED_MIME_TYPES.has(sniffed)) {
        throw badRequest(
          "UNSUPPORTED_FILE_TYPE",
          "Upload a PNG, JPEG, or WebP image or a PDF invoice. The file contents did not match a supported format.",
        );
      }
      const declared = normalizeDeclaredType(file.type);
      if (declared && declared !== sniffed) {
        throw badRequest(
          "UNSUPPORTED_FILE_TYPE",
          "The file contents do not match the declared file type. Upload the original invoice file.",
        );
      }

      input = {
        kind: "file",
        buffer,
        mimeType: sniffed,
        filename: file.name || "invoice",
      };
    } else {
      const body = await parseJson(request, textSchema);
      input = { kind: "text", text: body.text };
    }

    const result = await extractInvoice(input);
    return ok(result);
  });
}
