import "dotenv/config";
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import {
  Address,
  Asset,
  BASE_FEE,
  Keypair,
  Networks,
  Operation,
  TransactionBuilder,
  nativeToScVal,
  rpc,
  scValToNative,
  xdr,
} from "@stellar/stellar-sdk";

const ROOT = process.cwd();
const ENV_PATH = path.join(ROOT, ".env.local");
const RPC_URL = process.env.STELLAR_RPC_URL ?? "https://soroban-testnet.stellar.org";
const HORIZON_URL = process.env.STELLAR_HORIZON_URL ?? "https://horizon-testnet.stellar.org";
const PASSPHRASE = process.env.STELLAR_NETWORK_PASSPHRASE ?? Networks.TESTNET;
const USDC_ISSUER =
  process.env.USDC_ISSUER ?? "GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5";

const server = new rpc.Server(RPC_URL, { allowHttp: RPC_URL.startsWith("http://") });

function readEnvFile() {
  if (!fs.existsSync(ENV_PATH)) return {};
  const entries = {};
  for (const line of fs.readFileSync(ENV_PATH, "utf8").split(/\r?\n/)) {
    const match = /^([A-Z0-9_]+)=(.*)$/.exec(line);
    if (match) entries[match[1]] = match[2].replace(/^"|"$/g, "");
  }
  return entries;
}

function writeEnv(updates) {
  const current = fs.existsSync(ENV_PATH) ? fs.readFileSync(ENV_PATH, "utf8") : "";
  const lines = current.split(/\r?\n/).filter((line) => line.trim().length > 0);
  const map = new Map();
  for (const line of lines) {
    const match = /^([A-Z0-9_]+)=/.exec(line);
    if (match) map.set(match[1], line);
  }
  for (const [key, value] of Object.entries(updates)) {
    map.set(key, `${key}="${value}"`);
  }
  fs.writeFileSync(ENV_PATH, `${Array.from(map.values()).join("\n")}\n`, "utf8");
}

async function accountExists(address) {
  const response = await fetch(`${HORIZON_URL}/accounts/${address}`);
  return response.ok;
}

async function ensureFunded(keypair) {
  if (await accountExists(keypair.publicKey())) {
    console.log(`Deployer ${keypair.publicKey()} already funded.`);
    return;
  }
  console.log(`Funding deployer ${keypair.publicKey()} with Friendbot...`);
  const response = await fetch(
    `https://friendbot.stellar.org?addr=${encodeURIComponent(keypair.publicKey())}`,
  );
  if (!response.ok) {
    throw new Error(`Friendbot failed: ${response.status} ${await response.text()}`);
  }
  for (let attempt = 0; attempt < 20; attempt += 1) {
    if (await accountExists(keypair.publicKey())) {
      console.log("Deployer funded.");
      return;
    }
    await new Promise((resolve) => setTimeout(resolve, 1500));
  }
  throw new Error("Friendbot funding did not appear on Horizon.");
}

async function waitForTransaction(hash) {
  for (let attempt = 0; attempt < 40; attempt += 1) {
    const result = await server.getTransaction(hash);
    if (result.status === "SUCCESS") return result;
    if (result.status === "FAILED") {
      throw new Error(
        `Transaction ${hash} failed: ${JSON.stringify(result.resultXdr ?? null)}`,
      );
    }
    await new Promise((resolve) => setTimeout(resolve, 1500));
  }
  throw new Error(`Transaction ${hash} was not confirmed in time.`);
}

async function submit(keypair, transaction, { expectReturn = false } = {}) {
  const simulation = await server.simulateTransaction(transaction);
  if (rpc.Api.isSimulationError(simulation)) {
    throw new Error(`Simulation failed: ${simulation.error}`);
  }
  const returnValue =
    expectReturn && simulation.result ? scValToNative(simulation.result.retval) : null;

  const prepared = await server.prepareTransaction(transaction);
  prepared.sign(keypair);
  const hash = Buffer.from(prepared.hash()).toString("hex");
  const sent = await server.sendTransaction(prepared);
  if (sent.status !== "PENDING" && sent.status !== "DUPLICATE") {
    throw new Error(
      `Submit rejected (${sent.status}): ${sent.errorResultXdr ?? "no result XDR"}`,
    );
  }
  await waitForTransaction(hash);
  console.log(`  confirmed ${hash}`);
  return { hash, returnValue };
}

async function uploadWasm(keypair, wasmPath) {
  const wasm = fs.readFileSync(wasmPath);
  console.log(`Uploading ${path.basename(wasmPath)} (${wasm.length} bytes)...`);
  const account = await server.getAccount(keypair.publicKey());
  const tx = new TransactionBuilder(account, {
    fee: BASE_FEE,
    networkPassphrase: PASSPHRASE,
  })
    .addOperation(Operation.uploadContractWasm({ wasm }))
    .setTimeout(120)
    .build();
  await submit(keypair, tx);
  return crypto.createHash("sha256").update(wasm).digest("hex");
}

async function contractCall(keypair, contractId, method, args = []) {
  const account = await server.getAccount(keypair.publicKey());
  const tx = new TransactionBuilder(account, {
    fee: BASE_FEE,
    networkPassphrase: PASSPHRASE,
  })
    .addOperation(
      Operation.invokeContractFunction({
        contract: contractId,
        function: method,
        args,
      }),
    )
    .setTimeout(60)
    .build();
  const simulation = await server.simulateTransaction(tx);
  if (rpc.Api.isSimulationError(simulation)) {
    throw new Error(`${method} simulation failed: ${simulation.error}`);
  }
  return simulation.result ? scValToNative(simulation.result.retval) : null;
}

async function ensureAssetContract(keypair, asset) {
  const contractId = asset.contractId(PASSPHRASE);
  try {
    await contractCall(keypair, contractId, "decimals");
    console.log(`Asset contract ${asset.getCode()} ready at ${contractId}`);
    return contractId;
  } catch (error) {
    console.log(`Asset contract ${asset.getCode()} not deployed yet; deploying...`);
    const account = await server.getAccount(keypair.publicKey());
    const tx = new TransactionBuilder(account, {
      fee: BASE_FEE,
      networkPassphrase: PASSPHRASE,
    })
      .addOperation(Operation.createStellarAssetContract({ asset }))
      .setTimeout(120)
      .build();
    try {
      await submit(keypair, tx);
    } catch (deployError) {
      throw new Error(
        `Could not deploy the ${asset.getCode()} Stellar Asset Contract: ${deployError.message}`,
      );
    }
    return contractId;
  }
}

async function main() {
  console.log(`Kendali chain setup on ${PASSPHRASE}`);
  const env = readEnvFile();

  const deployerSecret =
    process.env.STELLAR_DEPLOYER_SECRET || env.STELLAR_DEPLOYER_SECRET || Keypair.random().secret();
  const deployer = Keypair.fromSecret(deployerSecret);

  const sessionSecret =
    process.env.SESSION_SECRET || env.SESSION_SECRET || crypto.randomBytes(48).toString("hex");

  writeEnv({
    DATABASE_URL: env.DATABASE_URL ?? "file:./dev.db",
    APP_URL: env.APP_URL ?? "http://localhost:3000",
    SESSION_SECRET: sessionSecret,
    STELLAR_NETWORK: env.STELLAR_NETWORK ?? "testnet",
    STELLAR_RPC_URL: RPC_URL,
    STELLAR_HORIZON_URL: HORIZON_URL,
    STELLAR_NETWORK_PASSPHRASE: PASSPHRASE,
    STELLAR_EXPLORER_BASE: env.STELLAR_EXPLORER_BASE ?? "https://stellar.expert/explorer/testnet",
    USDC_ISSUER,
    STELLAR_DEPLOYER_SECRET: deployerSecret,
    OPENROUTER_API_KEY: env.OPENROUTER_API_KEY ?? "",
    OPENROUTER_BASE_URL: env.OPENROUTER_BASE_URL ?? "https://openrouter.ai/api/v1",
    OPENROUTER_MODEL: env.OPENROUTER_MODEL ?? "openrouter/free",
  });

  await ensureFunded(deployer);

  const usdc = new Asset("USDC", USDC_ISSUER);
  await ensureAssetContract(deployer, usdc);
  await ensureAssetContract(deployer, Asset.native());

  // Additive redeploy: `--new-factory` (or KENDALI_DEPLOY_NEW_FACTORY=true)
  // uploads the current Wasm and deploys a fresh factory while leaving the
  // previous factory contract untouched on-chain and remembered in the env.
  const forceNewFactory =
    process.argv.includes("--new-factory") || process.env.KENDALI_DEPLOY_NEW_FACTORY === "true";

  const existingFactory = process.env.KENDALI_FACTORY_CONTRACT_ID || env.KENDALI_FACTORY_CONTRACT_ID;
  if (existingFactory && !forceNewFactory) {
    try {
      const admin = await contractCall(deployer, existingFactory, "get_admin");
      console.log(`Existing factory ${existingFactory} is reachable (admin ${admin}).`);
      writeEnv({ KENDALI_FACTORY_CONTRACT_ID: existingFactory });
      return;
    } catch {
      console.log(`Configured factory ${existingFactory} is not reachable; deploying a new one.`);
    }
  }
  if (existingFactory && forceNewFactory) {
    console.log(`Keeping previous factory ${existingFactory} deployed; deploying a new factory.`);
    writeEnv({ KENDALI_PREVIOUS_FACTORY_CONTRACT_ID: existingFactory });
  }

  const treasuryWasm = await uploadWasm(
    deployer,
    path.join(ROOT, "contracts", "target", "wasm32v1-none", "release", "kendali_treasury.wasm"),
  );
  const factoryWasm = await uploadWasm(
    deployer,
    path.join(ROOT, "contracts", "target", "wasm32v1-none", "release", "kendali_factory.wasm"),
  );
  console.log(`Treasury wasm hash: ${treasuryWasm}`);
  console.log(`Factory wasm hash: ${factoryWasm}`);

  const account = await server.getAccount(deployer.publicKey());
  const salt = crypto.randomBytes(32);
  const deployTx = new TransactionBuilder(account, {
    fee: BASE_FEE,
    networkPassphrase: PASSPHRASE,
  })
    .addOperation(
      Operation.createCustomContract({
        address: new Address(deployer.publicKey()),
        wasmHash: Buffer.from(factoryWasm, "hex"),
        salt,
        constructorArgs: [
          new Address(deployer.publicKey()).toScVal(),
          xdr.ScVal.scvBytes(Buffer.from(treasuryWasm, "hex")),
        ],
      }),
    )
    .setTimeout(120)
    .build();

  console.log("Deploying the Kendali factory...");
  const deployed = await submit(deployer, deployTx, { expectReturn: true });
  const factoryId = deployed.returnValue;
  if (typeof factoryId !== "string" || !factoryId.startsWith("C")) {
    throw new Error(`Unexpected factory deploy return value: ${String(factoryId)}`);
  }

  const admin = await contractCall(deployer, factoryId, "get_admin");
  const storedWasm = Buffer.from(
    await contractCall(deployer, factoryId, "get_treasury_wasm"),
  ).toString("hex");
  if (storedWasm !== treasuryWasm) {
    throw new Error("Factory did not store the expected treasury wasm hash.");
  }

  writeEnv({
    KENDALI_FACTORY_CONTRACT_ID: factoryId,
    KENDALI_TREASURY_WASM_HASH: treasuryWasm,
    KENDALI_FACTORY_WASM_HASH: factoryWasm,
  });

  console.log("");
  console.log("Kendali factory deployed.");
  console.log(`  Factory: ${factoryId}`);
  console.log(`  Admin:   ${admin}`);
  console.log(`  Wasm:    ${treasuryWasm}`);
  console.log(`  USDC:    ${usdc.contractId(PASSPHRASE)}`);
  console.log(`  XLM:     ${Asset.native().contractId(PASSPHRASE)}`);
  console.log("");
  console.log("Values written to .env.local. Restart the dev server.");
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
