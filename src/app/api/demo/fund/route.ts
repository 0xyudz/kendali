import type { NextRequest } from "next/server";
import { StrKey } from "@stellar/stellar-sdk";
import { z } from "zod";
import { sleep } from "@/lib/async";
import { getConfig } from "@/server/config";
import {
  AppError,
  badRequest,
  clientIp,
  handle,
  ok,
  parseJson,
  requireSameOrigin,
} from "@/server/http";
import { enforceRateLimit } from "@/server/rate-limit";
import { getHorizonServer, horizonUnavailable } from "@/server/stellar/client";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const FRIENDBOT_URL = "https://friendbot.stellar.org";
const FUND_POLL_ATTEMPTS = 12;
const FUND_POLL_INTERVAL_MS = 1_500;

const fundSchema = z.object({
  address: z.string().trim().min(1).max(100),
});

async function accountExists(address: string): Promise<boolean> {
  try {
    await getHorizonServer().loadAccount(address);
    return true;
  } catch (error) {
    const status = (error as { response?: { status?: number } })?.response?.status;
    if (status === 404) return false;
    throw horizonUnavailable(error);
  }
}

/**
 * Funds a browser-generated demo wallet from Friendbot. Testnet only: the
 * route is a thin, rate-limited proxy so the browser never needs to reach
 * Friendbot directly (the app's CSP only allows same-origin connections).
 *
 * No key material is accepted or stored here — only the public address.
 */
export async function POST(request: NextRequest) {
  return handle(async () => {
    requireSameOrigin(request);

    if (getConfig().stellar.network !== "testnet") {
      throw new AppError(
        404,
        "DEMO_UNAVAILABLE",
        "The demo wallet is only available on Stellar testnet.",
      );
    }

    await enforceRateLimit(`demo-fund:ip:${clientIp(request)}`, 5, 10 * 60_000);

    const body = await parseJson(request, fundSchema);
    if (!StrKey.isValidEd25519PublicKey(body.address)) {
      throw badRequest("INVALID_ADDRESS", "Enter a valid Stellar account address (G...).");
    }

    if (await accountExists(body.address)) {
      return ok({ address: body.address, funded: true, existing: true });
    }

    let friendbotStatus: number | null = null;
    try {
      const response = await fetch(
        `${FRIENDBOT_URL}/?addr=${encodeURIComponent(body.address)}`,
        { signal: AbortSignal.timeout(20_000) },
      );
      friendbotStatus = response.status;
    } catch (error) {
      console.error(
        "[kendali] Friendbot request failed:",
        error instanceof Error ? error.message : String(error),
      );
      throw new AppError(
        502,
        "FRIENDBOT_UNAVAILABLE",
        "Friendbot is unreachable right now. Try again in a minute.",
      );
    }

    // Friendbot returns before the ledger closes; wait until Horizon can see
    // the account so the sign-in challenge does not race the funding.
    for (let attempt = 0; attempt < FUND_POLL_ATTEMPTS; attempt += 1) {
      await sleep(FUND_POLL_INTERVAL_MS);
      if (await accountExists(body.address)) {
        return ok({ address: body.address, funded: true, existing: false });
      }
    }

    if (friendbotStatus !== null && friendbotStatus >= 400 && friendbotStatus < 500) {
      throw new AppError(
        502,
        "FRIENDBOT_FAILED",
        "Friendbot rejected the funding request. Try again in a minute.",
      );
    }
    throw new AppError(
      504,
      "FRIENDBOT_TIMEOUT",
      "Friendbot accepted the request but the account is not visible yet. Try again in a few seconds.",
    );
  });
}
