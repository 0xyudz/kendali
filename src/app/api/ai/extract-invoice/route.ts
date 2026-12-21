import type { NextRequest } from "next/server";
import { z } from "zod";
import { requireSession } from "@/server/auth";
import { getConfig } from "@/server/config";
import {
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

    enforceRateLimit(`ai:user:${session.address}`, config.limits.aiPerHour, 60 * 60 * 1000);
    enforceRateLimit(`ai:ip:${clientIp(request)}`, config.limits.aiPerHour * 3, 60 * 60 * 1000);

    const contentType = request.headers.get("content-type") ?? "";
    let input: InvoiceInput;

    if (contentType.toLowerCase().includes("multipart/form-data")) {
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
      input = {
        kind: "file",
        buffer,
        mimeType: file.type || "application/octet-stream",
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
