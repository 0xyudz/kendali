import { Asset, StrKey } from "@stellar/stellar-sdk";
import { z } from "zod";

export class ConfigError extends Error {
  readonly issues: string[];

  constructor(issues: string[]) {
    super(`Kendali configuration is incomplete or invalid:\n- ${issues.join("\n- ")}`);
    this.name = "ConfigError";
    this.issues = issues;
  }
}

export interface AssetConfig {
  code: string;
  issuer: string | null;
  contractId: string;
}

export interface StellarConfig {
  network: "testnet" | "mainnet" | "custom";
  rpcUrl: string;
  horizonUrl: string;
  networkPassphrase: string;
  explorerBase: string;
  factoryContractId: string;
  assets: AssetConfig[];
}

export interface AppConfig {
  appUrl: string;
  databaseUrl: string;
  sessionSecret: string;
  stellar: StellarConfig;
  openai: {
    apiKey: string | null;
    model: string;
  };
  limits: {
    aiPerHour: number;
    agentPerMinute: number;
  };
}

const NETWORK_DEFAULTS: Record<
  "testnet" | "mainnet",
  {
    rpcUrl: string | null;
    horizonUrl: string;
    networkPassphrase: string;
    explorerBase: string;
    usdcIssuer: string;
  }
> = {
  testnet: {
    rpcUrl: "https://soroban-testnet.stellar.org",
    horizonUrl: "https://horizon-testnet.stellar.org",
    networkPassphrase: "Test SDF Network ; September 2015",
    explorerBase: "https://stellar.expert/explorer/testnet",
    usdcIssuer: "GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5",
  },
  mainnet: {
    // Public mainnet RPC providers differ; require an explicit endpoint.
    rpcUrl: null,
    horizonUrl: "https://horizon.stellar.org",
    networkPassphrase: "Public Global Stellar Network ; September 2015",
    explorerBase: "https://stellar.expert/explorer/public",
    usdcIssuer: "GA5ZSEJYB37JRC5AVCIA5MOP4RHTM335X2KGX3IHOJAPP5RE34K4KZVN",
  },
};

const envSchema = z.object({
  DATABASE_URL: z.string().trim().min(1, "DATABASE_URL is required."),
  APP_URL: z.string().trim().url("APP_URL must be a valid URL.").default("http://localhost:3000"),
  SESSION_SECRET: z
    .string()
    .min(32, "SESSION_SECRET must contain at least 32 characters."),
  STELLAR_NETWORK: z.enum(["testnet", "mainnet", "custom"]).default("testnet"),
  STELLAR_RPC_URL: z.string().trim().url("STELLAR_RPC_URL must be a valid URL.").optional(),
  STELLAR_HORIZON_URL: z
    .string()
    .trim()
    .url("STELLAR_HORIZON_URL must be a valid URL.")
    .optional(),
  STELLAR_NETWORK_PASSPHRASE: z.string().trim().min(1).optional(),
  STELLAR_EXPLORER_BASE: z
    .string()
    .trim()
    .url("STELLAR_EXPLORER_BASE must be a valid URL.")
    .optional(),
  USDC_ISSUER: z.string().trim().optional(),
  KENDALI_FACTORY_CONTRACT_ID: z
    .string({
      required_error:
        "KENDALI_FACTORY_CONTRACT_ID is required. Run `npm run chain:setup` first.",
    })
    .trim()
    .min(1, "KENDALI_FACTORY_CONTRACT_ID is required. Run `npm run chain:setup` first.")
    .refine(
      (value) => StrKey.isValidContract(value),
      "KENDALI_FACTORY_CONTRACT_ID must be a valid Soroban contract address (C...).",
    ),
  OPENAI_API_KEY: z.string().trim().optional(),
  OPENAI_MODEL: z.string().trim().min(1).default("gpt-4o-mini"),
  AI_RATE_LIMIT_PER_HOUR: z.coerce.number().int().positive().max(10_000).default(20),
  AGENT_RATE_LIMIT_PER_MINUTE: z.coerce.number().int().positive().max(10_000).default(30),
});

function emptyToUndefined(value: string | undefined): string | undefined {
  if (value == null) return undefined;
  const trimmed = value.trim();
  return trimmed.length === 0 ? undefined : trimmed;
}

function buildConfig(env: NodeJS.ProcessEnv): AppConfig {
  const normalized = Object.fromEntries(
    Object.entries(env).map(([key, value]) => [key, emptyToUndefined(value)]),
  );
  // Required-but-empty keys must fail validation instead of silently using defaults.
  for (const key of ["DATABASE_URL", "SESSION_SECRET", "STELLAR_NETWORK"] as const) {
    if (normalized[key] === undefined && env[key] !== undefined) {
      normalized[key] = "";
    }
  }

  const parsed = envSchema.safeParse(normalized);
  if (!parsed.success) {
    throw new ConfigError(
      parsed.error.issues.map((issue) => `${issue.path.join(".") || "env"}: ${issue.message}`),
    );
  }
  const data = parsed.data;
  const issues: string[] = [];

  const network = data.STELLAR_NETWORK;
  const defaults = network === "custom" ? null : NETWORK_DEFAULTS[network];

  const rpcUrl = data.STELLAR_RPC_URL ?? defaults?.rpcUrl ?? undefined;
  const horizonUrl = data.STELLAR_HORIZON_URL ?? defaults?.horizonUrl;
  const networkPassphrase = data.STELLAR_NETWORK_PASSPHRASE ?? defaults?.networkPassphrase;
  const explorerBase = data.STELLAR_EXPLORER_BASE ?? defaults?.explorerBase;
  const usdcIssuer = data.USDC_ISSUER ?? defaults?.usdcIssuer;

  if (!rpcUrl) issues.push("STELLAR_RPC_URL is required for this network.");
  if (!horizonUrl) issues.push("STELLAR_HORIZON_URL is required for this network.");
  if (!networkPassphrase) issues.push("STELLAR_NETWORK_PASSPHRASE is required for this network.");
  if (!explorerBase) issues.push("STELLAR_EXPLORER_BASE is required for this network.");
  if (!usdcIssuer) issues.push("USDC_ISSUER is required.");

  const factoryContractId = data.KENDALI_FACTORY_CONTRACT_ID;

  if (usdcIssuer && !StrKey.isValidEd25519PublicKey(usdcIssuer)) {
    issues.push("USDC_ISSUER must be a valid Stellar account address (G...).");
  }

  if (issues.length > 0) {
    throw new ConfigError(issues);
  }

  const assets: AssetConfig[] = [];
  const usdcAsset = new Asset("USDC", usdcIssuer as string);
  assets.push({
    code: "USDC",
    issuer: usdcIssuer as string,
    contractId: usdcAsset.contractId(networkPassphrase as string),
  });
  assets.push({
    code: "XLM",
    issuer: null,
    contractId: Asset.native().contractId(networkPassphrase as string),
  });

  return {
    appUrl: data.APP_URL.replace(/\/+$/, ""),
    databaseUrl: data.DATABASE_URL,
    sessionSecret: data.SESSION_SECRET,
    stellar: {
      network,
      rpcUrl: rpcUrl as string,
      horizonUrl: horizonUrl as string,
      networkPassphrase: networkPassphrase as string,
      explorerBase: (explorerBase as string).replace(/\/+$/, ""),
      factoryContractId: factoryContractId as string,
      assets,
    },
    openai: {
      apiKey: data.OPENAI_API_KEY ?? null,
      model: data.OPENAI_MODEL,
    },
    limits: {
      aiPerHour: data.AI_RATE_LIMIT_PER_HOUR,
      agentPerMinute: data.AGENT_RATE_LIMIT_PER_MINUTE,
    },
  };
}

let cachedConfig: AppConfig | null = null;

export function getConfig(): AppConfig {
  if (!cachedConfig) {
    cachedConfig = buildConfig(process.env);
  }
  return cachedConfig;
}

export function resetConfigCache(): void {
  cachedConfig = null;
}

export function getAssetConfig(code: string): AssetConfig | undefined {
  return getConfig().stellar.assets.find((asset) => asset.code === code);
}

export function requireAssetConfig(code: string): AssetConfig {
  const asset = getAssetConfig(code);
  if (!asset) {
    throw new ConfigError([`Unsupported asset "${code}".`]);
  }
  return asset;
}

export function explorerTxUrl(hash: string): string {
  return `${getConfig().stellar.explorerBase}/tx/${hash}`;
}

export function explorerContractUrl(contractId: string): string {
  return `${getConfig().stellar.explorerBase}/contract/${contractId}`;
}

export function explorerAccountUrl(address: string): string {
  return `${getConfig().stellar.explorerBase}/account/${address}`;
}

export function getPublicConfig(): {
  appUrl: string;
  network: string;
  networkPassphrase: string;
  rpcUrl: string;
  horizonUrl: string;
  explorerBase: string;
  factoryContractId: string;
  assets: AssetConfig[];
  aiConfigured: boolean;
  aiModel: string | null;
} {
  const config = getConfig();
  return {
    appUrl: config.appUrl,
    network: config.stellar.network,
    networkPassphrase: config.stellar.networkPassphrase,
    rpcUrl: config.stellar.rpcUrl,
    horizonUrl: config.stellar.horizonUrl,
    explorerBase: config.stellar.explorerBase,
    factoryContractId: config.stellar.factoryContractId,
    assets: config.stellar.assets,
    aiConfigured: Boolean(config.openai.apiKey),
    aiModel: config.openai.apiKey ? config.openai.model : null,
  };
}
