import { StrKey } from "@stellar/stellar-sdk";
import { afterEach, describe, expect, it } from "vitest";
import {
  ConfigError,
  getConfig,
  getPublicConfig,
  resetConfigCache,
} from "@/server/config";

const FACTORY_ID = StrKey.encodeContract(Buffer.alloc(32, 7));
const SESSION_SECRET = "a".repeat(48);

const MANAGED_KEYS = [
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
  "OPENROUTER_API_KEY",
  "OPENROUTER_BASE_URL",
  "OPENROUTER_MODEL",
  "OPENAI_API_KEY",
  "OPENAI_MODEL",
  "AI_RATE_LIMIT_PER_HOUR",
  "AGENT_RATE_LIMIT_PER_MINUTE",
  "TRUST_PROXY",
] as const;

const originalEnv: Record<string, string | undefined> = {};

function setEnv(overrides: Record<string, string | undefined>): void {
  for (const key of MANAGED_KEYS) {
    if (!(key in originalEnv)) originalEnv[key] = process.env[key];
    delete process.env[key];
  }
  for (const [key, value] of Object.entries(overrides)) {
    if (value === undefined) {
      delete process.env[key];
    } else {
      process.env[key] = value;
    }
  }
  resetConfigCache();
}

function baseEnv(overrides: Record<string, string | undefined> = {}): Record<string, string | undefined> {
  return {
    DATABASE_URL: "file:./test.db",
    SESSION_SECRET,
    KENDALI_FACTORY_CONTRACT_ID: FACTORY_ID,
    ...overrides,
  };
}

function captureConfigError(): ConfigError {
  try {
    getConfig();
  } catch (error) {
    expect(error).toBeInstanceOf(ConfigError);
    return error as ConfigError;
  }
  throw new Error("Expected getConfig() to throw ConfigError");
}

afterEach(() => {
  for (const key of MANAGED_KEYS) {
    const value = originalEnv[key];
    if (value === undefined) {
      delete process.env[key];
    } else {
      process.env[key] = value;
    }
    delete originalEnv[key];
  }
  resetConfigCache();
});

describe("getConfig", () => {
  it("applies testnet defaults and derives asset contract IDs", () => {
    setEnv(baseEnv());
    const config = getConfig();
    expect(config.appUrl).toBe("http://localhost:3000");
    expect(config.stellar.network).toBe("testnet");
    expect(config.stellar.rpcUrl).toBe("https://soroban-testnet.stellar.org");
    expect(config.stellar.horizonUrl).toBe("https://horizon-testnet.stellar.org");
    expect(config.stellar.networkPassphrase).toBe("Test SDF Network ; September 2015");
    expect(config.stellar.explorerBase).toBe("https://stellar.expert/explorer/testnet");
    expect(config.stellar.factoryContractId).toBe(FACTORY_ID);
    expect(config.stellar.assets.map((asset) => asset.code)).toEqual(["USDC", "XLM"]);
    expect(config.stellar.assets[1].issuer).toBeNull();
    expect(config.stellar.assets[1].contractId).toBe(
      "CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC",
    );
    expect(config.openrouter).toEqual({
      apiKey: null,
      baseUrl: "https://openrouter.ai/api/v1",
      model: "openrouter/free",
    });
    expect(config.limits).toEqual({ aiPerHour: 20, agentPerMinute: 30 });
    expect(config.trustProxy).toBe(false);
  });

  it("only trusts forwarded headers when TRUST_PROXY is explicitly enabled", () => {
    setEnv(baseEnv({ TRUST_PROXY: "true" }));
    expect(getConfig().trustProxy).toBe(true);

    setEnv(baseEnv({ TRUST_PROXY: "false" }));
    expect(getConfig().trustProxy).toBe(false);

    setEnv(baseEnv({ TRUST_PROXY: "yes" }));
    expect(captureConfigError().issues.join("\n")).toContain("TRUST_PROXY");
  });

  it("does not require or read legacy OpenAI settings", () => {
    setEnv(baseEnv({ OPENAI_API_KEY: "sk-legacy", OPENAI_MODEL: "gpt-4o-mini" }));
    const config = getConfig();
    expect(config.openrouter.apiKey).toBeNull();
    expect(config.openrouter.model).toBe("openrouter/free");
    expect(getPublicConfig().aiConfigured).toBe(false);
  });

  it("accepts a valid OpenRouter configuration and normalizes the base URL", () => {
    setEnv(
      baseEnv({
        OPENROUTER_API_KEY: "  sk-or-v1-test-key  ",
        OPENROUTER_BASE_URL: "https://openrouter.ai/api/v1/",
        OPENROUTER_MODEL: "nvidia/nemotron-3.5-super-vl:free",
      }),
    );
    const config = getConfig();
    expect(config.openrouter).toEqual({
      apiKey: "sk-or-v1-test-key",
      baseUrl: "https://openrouter.ai/api/v1",
      model: "nvidia/nemotron-3.5-super-vl:free",
    });
  });

  it("exposes a public config that hides secrets", () => {
    setEnv(
      baseEnv({
        OPENROUTER_API_KEY: "sk-or-v1-test-key",
        OPENROUTER_MODEL: "z-ai/glm-5.3:free",
      }),
    );
    const publicConfig = getPublicConfig();
    expect(publicConfig.aiConfigured).toBe(true);
    expect(publicConfig.aiModel).toBe("z-ai/glm-5.3:free");
    const serialized = JSON.stringify(publicConfig);
    expect(serialized).not.toContain(SESSION_SECRET);
    expect(serialized).not.toContain("sk-or-v1-test-key");
    expect(serialized).not.toContain("openrouter.ai/api");
  });

  it("treats an empty OPENROUTER_API_KEY as not configured", () => {
    setEnv(baseEnv({ OPENROUTER_API_KEY: "   " }));
    const config = getConfig();
    expect(config.openrouter.apiKey).toBeNull();
    expect(getPublicConfig().aiConfigured).toBe(false);
    expect(getPublicConfig().aiModel).toBeNull();
  });

  it("rejects invalid OpenRouter configuration", () => {
    setEnv(baseEnv({ OPENROUTER_BASE_URL: "not-a-url" }));
    expect(captureConfigError().issues.join("\n")).toContain("OPENROUTER_BASE_URL");

    setEnv(baseEnv({ OPENROUTER_BASE_URL: "http://openrouter.ai/api/v1" }));
    expect(captureConfigError().issues.join("\n")).toContain("OPENROUTER_BASE_URL");

    setEnv(baseEnv({ OPENROUTER_BASE_URL: "https://user:pass@openrouter.ai/api/v1" }));
    expect(captureConfigError().issues.join("\n")).toContain("OPENROUTER_BASE_URL");

    setEnv(baseEnv({ OPENROUTER_BASE_URL: "https://openrouter.ai/api/v1?debug=1" }));
    expect(captureConfigError().issues.join("\n")).toContain("OPENROUTER_BASE_URL");

    setEnv(baseEnv({ OPENROUTER_API_KEY: "sk-or-v1-key with spaces" }));
    expect(captureConfigError().issues.join("\n")).toContain("OPENROUTER_API_KEY");
  });

  it("only allows the free router or free model variants", () => {
    for (const model of [
      "openai/gpt-4o",
      "openai/gpt-4o-mini",
      "anthropic/claude-sonnet-4.5",
      "openrouter/auto",
      "openrouter/free extra",
      "nvidia/nemotron-3.5-super-vl",
      "nvidia/nemotron-3.5-super-vl:free:paid",
    ]) {
      setEnv(baseEnv({ OPENROUTER_MODEL: model }));
      const joined = captureConfigError().issues.join("\n");
      expect(joined, `expected model "${model}" to be rejected`).toContain("OPENROUTER_MODEL");
    }

    for (const model of ["openrouter/free", "nvidia/nemotron-3.5-super-vl:free", "~z-ai/glm-latest:free"]) {
      setEnv(baseEnv({ OPENROUTER_MODEL: model }));
      expect(getConfig().openrouter.model).toBe(model);
    }
  });

  it("reports all missing required settings at once", () => {
    setEnv({});
    const error = captureConfigError();
    const joined = error.issues.join("\n");
    expect(joined).toContain("DATABASE_URL");
    expect(joined).toContain("SESSION_SECRET");
    expect(joined).toContain("KENDALI_FACTORY_CONTRACT_ID");
  });

  it("rejects short session secrets and invalid factory addresses", () => {
    setEnv(baseEnv({ SESSION_SECRET: "too-short" }));
    expect(captureConfigError().issues.join("\n")).toContain("SESSION_SECRET");

    setEnv(baseEnv({ KENDALI_FACTORY_CONTRACT_ID: "not-a-contract" }));
    expect(captureConfigError().issues.join("\n")).toContain("KENDALI_FACTORY_CONTRACT_ID");
  });

  it("rejects an invalid USDC issuer", () => {
    setEnv(baseEnv({ USDC_ISSUER: "not-an-account" }));
    expect(captureConfigError().issues.join("\n")).toContain("USDC_ISSUER");
  });

  it("requires an explicit RPC endpoint for mainnet", () => {
    setEnv(baseEnv({ STELLAR_NETWORK: "mainnet" }));
    const error = captureConfigError();
    expect(error.issues.join("\n")).toContain("STELLAR_RPC_URL");

    setEnv(baseEnv({ STELLAR_NETWORK: "mainnet", STELLAR_RPC_URL: "https://rpc.example.com" }));
    const config = getConfig();
    expect(config.stellar.network).toBe("mainnet");
    expect(config.stellar.networkPassphrase).toBe("Public Global Stellar Network ; September 2015");
    expect(config.stellar.explorerBase).toBe("https://stellar.expert/explorer/public");
    expect(config.stellar.rpcUrl).toBe("https://rpc.example.com");
  });

  it("requires every network endpoint for custom networks", () => {
    setEnv(baseEnv({ STELLAR_NETWORK: "custom" }));
    const error = captureConfigError();
    const joined = error.issues.join("\n");
    expect(joined).toContain("STELLAR_RPC_URL");
    expect(joined).toContain("STELLAR_HORIZON_URL");
    expect(joined).toContain("STELLAR_NETWORK_PASSPHRASE");
    expect(joined).toContain("STELLAR_EXPLORER_BASE");
  });

  it("accepts a fully specified custom network and overrides", () => {
    setEnv(
      baseEnv({
        STELLAR_NETWORK: "custom",
        STELLAR_RPC_URL: "https://rpc.custom.example",
        STELLAR_HORIZON_URL: "https://horizon.custom.example",
        STELLAR_NETWORK_PASSPHRASE: "Custom Network ; 2026",
        STELLAR_EXPLORER_BASE: "https://explorer.custom.example/",
        USDC_ISSUER: "GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5",
        AI_RATE_LIMIT_PER_HOUR: "5",
        AGENT_RATE_LIMIT_PER_MINUTE: "7",
        APP_URL: "https://app.kendali.example/",
      }),
    );
    const config = getConfig();
    expect(config.appUrl).toBe("https://app.kendali.example");
    expect(config.stellar.explorerBase).toBe("https://explorer.custom.example");
    expect(config.stellar.networkPassphrase).toBe("Custom Network ; 2026");
    expect(config.limits).toEqual({ aiPerHour: 5, agentPerMinute: 7 });
  });
});
