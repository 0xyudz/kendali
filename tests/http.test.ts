import { NextRequest } from "next/server";
import { StrKey } from "@stellar/stellar-sdk";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { resetConfigCache } from "@/server/config";
import { AppError, requireSameOrigin } from "@/server/http";

const FACTORY_ID = StrKey.encodeContract(Buffer.alloc(32, 5));
const ENV_KEYS = [
  "DATABASE_URL",
  "APP_URL",
  "SESSION_SECRET",
  "STELLAR_NETWORK",
  "STELLAR_RPC_URL",
  "STELLAR_HORIZON_URL",
  "STELLAR_NETWORK_PASSPHRASE",
  "STELLAR_EXPLORER_BASE",
  "USDC_ISSUER",
  "KENDALI_FACTORY_CONTRACT_ID",
] as const;

const originalEnv: Record<string, string | undefined> = {};

beforeAll(() => {
  for (const key of ENV_KEYS) originalEnv[key] = process.env[key];
  process.env.DATABASE_URL = "file:./test.db";
  process.env.APP_URL = "http://localhost:3000";
  process.env.SESSION_SECRET = "s".repeat(48);
  process.env.STELLAR_NETWORK = "testnet";
  process.env.KENDALI_FACTORY_CONTRACT_ID = FACTORY_ID;
  delete process.env.STELLAR_RPC_URL;
  delete process.env.STELLAR_HORIZON_URL;
  delete process.env.STELLAR_NETWORK_PASSPHRASE;
  delete process.env.STELLAR_EXPLORER_BASE;
  delete process.env.USDC_ISSUER;
  resetConfigCache();
});

afterAll(() => {
  for (const key of ENV_KEYS) {
    if (originalEnv[key] === undefined) delete process.env[key];
    else process.env[key] = originalEnv[key];
  }
  resetConfigCache();
});

function post(url: string, headers: Record<string, string> = {}): NextRequest {
  return new NextRequest(url, { method: "POST", headers });
}

function expectOriginRejected(request: NextRequest): void {
  try {
    requireSameOrigin(request);
    throw new Error("Expected requireSameOrigin to throw");
  } catch (error) {
    expect(error).toBeInstanceOf(AppError);
    expect((error as AppError).status).toBe(403);
    expect((error as AppError).code).toBe("ORIGIN_NOT_ALLOWED");
  }
}

describe("requireSameOrigin", () => {
  it("allows the configured APP_URL origin", () => {
    const request = post("http://localhost:3000/api/auth/challenge", {
      origin: "http://localhost:3000",
      host: "localhost:3000",
    });
    expect(() => requireSameOrigin(request)).not.toThrow();
  });

  it("allows the origin of the host the request reached (e.g. LAN address)", () => {
    const request = post("http://192.168.56.1:3000/api/auth/challenge", {
      origin: "http://192.168.56.1:3000",
      host: "192.168.56.1:3000",
    });
    expect(() => requireSameOrigin(request)).not.toThrow();
  });

  it("allows a reverse-proxy origin via forwarded host and proto", () => {
    const request = post("http://127.0.0.1:3000/api/auth/challenge", {
      origin: "https://kendali.example.com",
      "x-forwarded-host": "kendali.example.com",
      "x-forwarded-proto": "https",
    });
    expect(() => requireSameOrigin(request)).not.toThrow();
  });

  it("rejects a cross-site origin", () => {
    expectOriginRejected(
      post("http://192.168.56.1:3000/api/auth/challenge", {
        origin: "https://evil.example",
        host: "192.168.56.1:3000",
      }),
    );
  });

  it("rejects an origin that only differs by scheme", () => {
    expectOriginRejected(
      post("http://localhost:3000/api/auth/challenge", {
        origin: "https://localhost:3000",
        host: "localhost:3000",
      }),
    );
  });

  it("rejects a forwarded host origin when the browser Origin differs", () => {
    expectOriginRejected(
      post("http://127.0.0.1:3000/api/auth/challenge", {
        origin: "https://evil.example",
        "x-forwarded-host": "kendali.example.com",
        "x-forwarded-proto": "https",
      }),
    );
  });

  it("ignores GET requests", () => {
    const request = new NextRequest("http://localhost:3000/api/treasury", {
      method: "GET",
      headers: { origin: "https://evil.example", host: "localhost:3000" },
    });
    expect(() => requireSameOrigin(request)).not.toThrow();
  });

  it("rejects requests without Origin when sec-fetch-site is cross-site", () => {
    expectOriginRejected(
      post("http://localhost:3000/api/auth/challenge", {
        host: "localhost:3000",
        "sec-fetch-site": "cross-site",
      }),
    );
  });

  it("allows non-browser requests without Origin or cross-site hints", () => {
    expect(() =>
      requireSameOrigin(post("http://localhost:3000/api/auth/challenge", { host: "localhost:3000" })),
    ).not.toThrow();
  });
});
