import { shortenAddress } from "./format";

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
