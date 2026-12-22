import { apiFetch } from "./api";
import { shortenAddress } from "./format";
import type { Keypair, Transaction } from "@stellar/stellar-sdk";

export class WalletError extends Error {
  readonly code: string;

  constructor(code: string, message: string) {
    super(message);
    this.name = "WalletError";
    this.code = code;
  }
}

type WalletSdk = typeof import("@stellar/varial-sdk");

async function loadWalletSdk(): Promise<WalletSdk> {
  try {
    return await import("@stellar/varial-sdk");
  } catch {
    throw new WalletError(
      "WALLET_UNAVAILABLE",
      "The Stellar wallet extension could not be loaded. Install Varial (Stellar wallet) and reload the page.",
    );
  }
}

function describeWalletError(error: { message?: string } | undefined, fallback: string): string {
  const message = error?.message?.trim();
  return message && message.length > 0 ? message : fallback;
}

export interface ConnectedWallet {
  address: string;
  network: string;
  networkPassphrase: string;
}

type WalletProvider = "extension" | "demo";

const TESTNET_PASSPHRASE = "Test SDF Network ; September 2015";
const DEMO_SECRET_STORAGE_KEY = "kendali.demo.secret.v1";
const WALLET_PROVIDER_STORAGE_KEY = "kendali.wallet.provider.v1";

type StellarSdk = typeof import("@stellar/stellar-sdk");

function walletStorage(): Storage | null {
  try {
    if (typeof window === "undefined") return null;
    return window.localStorage;
  } catch {
    return null;
  }
}

/**
 * Which signer the next transaction should use. The choice survives reloads so
 * that a demo session can keep signing without reconnecting.
 */
function getWalletProvider(): WalletProvider {
  return walletStorage()?.getItem(WALLET_PROVIDER_STORAGE_KEY) === "demo"
    ? "demo"
    : "extension";
}

export function isDemoWalletActive(): boolean {
  return getWalletProvider() === "demo";
}

function setWalletProvider(provider: WalletProvider): void {
  try {
    walletStorage()?.setItem(WALLET_PROVIDER_STORAGE_KEY, provider);
  } catch {
    // Storage can be unavailable (private mode); the current page still works.
  }
}

/** Removes the browser-only demo key. Never touches a real wallet. */
function forgetDemoWallet(): void {
  try {
    const store = walletStorage();
    store?.removeItem(DEMO_SECRET_STORAGE_KEY);
    if (store?.getItem(WALLET_PROVIDER_STORAGE_KEY) === "demo") {
      store.removeItem(WALLET_PROVIDER_STORAGE_KEY);
    }
  } catch {
    // Nothing to clear.
  }
}

async function loadStellarSdk(): Promise<StellarSdk> {
  try {
    return await import("@stellar/stellar-sdk");
  } catch {
    throw new WalletError(
      "DEMO_WALLET_UNAVAILABLE",
      "The demo wallet library could not be loaded. Reload the page and try again.",
    );
  }
}

async function loadOrCreateDemoSecret(): Promise<string> {
  const store = walletStorage();
  const existing = store?.getItem(DEMO_SECRET_STORAGE_KEY);
  if (existing) return existing;

  const sdk = await loadStellarSdk();
  const secret = sdk.Keypair.random().secret();
  try {
    store?.setItem(DEMO_SECRET_STORAGE_KEY, secret);
  } catch {
    throw new WalletError(
      "DEMO_WALLET_STORAGE",
      "This browser could not store the demo wallet. Allow site storage and try again.",
    );
  }
  if (store?.getItem(DEMO_SECRET_STORAGE_KEY) !== secret) {
    throw new WalletError(
      "DEMO_WALLET_STORAGE",
      "This browser could not store the demo wallet. Allow site storage and try again.",
    );
  }
  return secret;
}

/**
 * Creates (or reuses) a testnet burner keypair in this browser, funds it from
 * Friendbot through the server, and marks it as the active signer. The secret
 * never leaves the browser and is only ever used for testnet transactions.
 */
export async function connectDemoWallet(options: {
  network: string;
  networkPassphrase: string;
}): Promise<ConnectedWallet> {
  if (options.networkPassphrase !== TESTNET_PASSPHRASE) {
    throw new WalletError(
      "DEMO_TESTNET_ONLY",
      "The demo wallet is only available on Stellar testnet.",
    );
  }

  const secret = await loadOrCreateDemoSecret();
  const sdk = await loadStellarSdk();
  let keypair: Keypair;
  try {
    keypair = sdk.Keypair.fromSecret(secret);
  } catch {
    forgetDemoWallet();
    throw new WalletError(
      "DEMO_WALLET_MISSING",
      "The stored demo wallet is invalid. Try again to create a new one.",
    );
  }

  const address = keypair.publicKey();
  await apiFetch<{ address: string; funded: boolean }>("/api/demo/fund", {
    method: "POST",
    body: { address },
  });

  setWalletProvider("demo");
  return {
    address,
    network: options.network,
    networkPassphrase: options.networkPassphrase,
  };
}

/**
 * Signs a testnet transaction with a demo secret. Exported separately from the
 * browser storage so the signing rules can be tested without a DOM.
 */
export async function signDemoXdr(
  xdr: string,
  secret: string,
  options: { networkPassphrase: string; address: string },
): Promise<string> {
  if (options.networkPassphrase !== TESTNET_PASSPHRASE) {
    throw new WalletError(
      "DEMO_TESTNET_ONLY",
      "The demo wallet only signs Stellar testnet transactions.",
    );
  }

  const sdk = await loadStellarSdk();
  let keypair: Keypair;
  try {
    keypair = sdk.Keypair.fromSecret(secret);
  } catch {
    throw new WalletError(
      "DEMO_WALLET_MISSING",
      "The stored demo wallet is invalid. Sign out and choose “Try demo wallet” again.",
    );
  }

  if (keypair.publicKey() !== options.address) {
    throw new WalletError(
      "WALLET_ACCOUNT_MISMATCH",
      `The demo wallet is ${shortenAddress(keypair.publicKey())}, but this action requires ${shortenAddress(options.address)}. Sign out and reconnect the demo wallet.`,
    );
  }

  let transaction: Transaction;
  try {
    const parsed = sdk.TransactionBuilder.fromXDR(xdr, options.networkPassphrase);
    if (!(parsed instanceof sdk.Transaction)) {
      throw new Error("Unsupported transaction type.");
    }
    transaction = parsed;
  } catch {
    throw new WalletError(
      "WALLET_SIGN_FAILED",
      "The prepared transaction could not be read.",
    );
  }

  transaction.sign(keypair);
  return transaction.toXDR();
}

async function signWithDemoWallet(
  xdr: string,
  options: { networkPassphrase: string; address: string },
): Promise<string> {
  const secret = walletStorage()?.getItem(DEMO_SECRET_STORAGE_KEY);
  if (!secret) {
    throw new WalletError(
      "DEMO_WALLET_MISSING",
      "This browser no longer has the demo wallet. Sign out and choose “Try demo wallet” again.",
    );
  }
  return signDemoXdr(xdr, secret, options);
}

/**
 * Requests access to the Varial (Stellar) browser wallet and reads its active
 * network. Fails explicitly when the extension is missing or access is denied.
 */
export async function connectWallet(): Promise<ConnectedWallet> {
  const sdk = await loadWalletSdk();

  let connection: Awaited<ReturnType<WalletSdk["isConnected"]>>;
  try {
    connection = await sdk.isConnected();
  } catch (error) {
    throw new WalletError(
      "WALLET_UNAVAILABLE",
      describeWalletError(
        error as { message?: string },
        "Could not reach the Stellar wallet extension. Make sure Varial is installed and unlocked.",
      ),
    );
  }
  if (connection.error || !connection.isConnected) {
    throw new WalletError(
      "WALLET_NOT_INSTALLED",
      connection.error
        ? describeWalletError(connection.error, "The Stellar wallet extension is not available.")
        : "No Stellar wallet extension was detected. Install Varial (Stellar wallet), unlock it, and reload this page.",
    );
  }

  let access: Awaited<ReturnType<WalletSdk["requestAccess"]>>;
  try {
    access = await sdk.requestAccess();
  } catch (error) {
    throw new WalletError(
      "WALLET_ACCESS_DENIED",
      describeWalletError(
        error as { message?: string },
        "The wallet did not share an account. Approve the connection request and try again.",
      ),
    );
  }
  if (access.error || !access.address) {
    throw new WalletError(
      "WALLET_ACCESS_DENIED",
      describeWalletError(
        access.error,
        "The wallet did not share an account. Approve the connection request and try again.",
      ),
    );
  }

  let network: Awaited<ReturnType<WalletSdk["getNetworkDetails"]>>;
  try {
    network = await sdk.getNetworkDetails();
  } catch (error) {
    throw new WalletError(
      "WALLET_NETWORK_ERROR",
      describeWalletError(
        error as { message?: string },
        "Could not read the wallet's active network.",
      ),
    );
  }
  if (network.error || !network.networkPassphrase) {
    throw new WalletError(
      "WALLET_NETWORK_ERROR",
      describeWalletError(network.error, "Could not read the wallet's active network."),
    );
  }

  setWalletProvider("extension");
  return {
    address: access.address,
    network: network.network,
    networkPassphrase: network.networkPassphrase,
  };
}

/**
 * How long a signature request may stay unanswered before the app gives up.
 * Long enough for a person to read and approve the prompt in the wallet, short
 * enough that a missing or locked extension can never leave the UI stuck on
 * "waiting for your signature" forever.
 */
const SIGN_TIMEOUT_MS = 180_000;

function withTimeout<T>(promise: Promise<T>, ms: number, onTimeout: () => Error): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(onTimeout()), ms);
    promise.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (error) => {
        clearTimeout(timer);
        reject(error);
      },
    );
  });
}

/**
 * Asks the wallet to sign a prepared transaction for the given network and
 * account. Refuses results signed by a different account than expected.
 *
 * The wallet SDK only times out its connection probe, not a signature request:
 * if the extension is missing or locked, `signTransaction` never settles. This
 * function therefore verifies the extension is reachable first and bounds the
 * request itself, so the caller always gets an explicit error.
 */
export async function signWithWallet(
  xdr: string,
  options: { networkPassphrase: string; address: string },
): Promise<string> {
  if (getWalletProvider() === "demo") {
    return signWithDemoWallet(xdr, options);
  }

  const sdk = await loadWalletSdk();

  let connection: Awaited<ReturnType<WalletSdk["isConnected"]>>;
  try {
    connection = await sdk.isConnected();
  } catch (error) {
    throw new WalletError(
      "WALLET_UNAVAILABLE",
      describeWalletError(
        error as { message?: string },
        "Could not reach the Stellar wallet extension. Make sure Varial is installed and unlocked.",
      ),
    );
  }
  if (connection.error || !connection.isConnected) {
    throw new WalletError(
      "WALLET_NOT_INSTALLED",
      connection.error
        ? describeWalletError(connection.error, "The Stellar wallet extension is not available.")
        : "No Stellar wallet extension was detected. Install Varial (Stellar wallet), unlock it, and reload this page.",
    );
  }

  let result: Awaited<ReturnType<WalletSdk["signTransaction"]>>;
  try {
    result = await withTimeout(
      sdk.signTransaction(xdr, {
        networkPassphrase: options.networkPassphrase,
        address: options.address,
      }),
      SIGN_TIMEOUT_MS,
      () =>
        new WalletError(
          "WALLET_SIGN_TIMEOUT",
          "The wallet did not respond. Open Varial, unlock it, approve the signature request, and try again.",
        ),
    );
  } catch (error) {
    if (error instanceof WalletError) throw error;
    throw new WalletError(
      "WALLET_SIGN_FAILED",
      describeWalletError(
        error as { message?: string },
        "The wallet could not sign the transaction. Open the wallet and try again.",
      ),
    );
  }

  if (result.error || !result.signedTxXdr) {
    throw new WalletError(
      "WALLET_SIGN_FAILED",
      describeWalletError(
        result.error,
        "The transaction was not signed in the wallet. Approve the signature request and try again.",
      ),
    );
  }
  if (result.signerAddress && result.signerAddress !== options.address) {
    throw new WalletError(
      "WALLET_ACCOUNT_MISMATCH",
      `The wallet signed with ${shortenAddress(result.signerAddress)}, but this action requires ${shortenAddress(options.address)}. Switch accounts in the wallet and try again.`,
    );
  }
  return result.signedTxXdr;
}
