import {
  Account,
  BASE_FEE,
  Keypair,
  Networks,
  Operation,
  TransactionBuilder,
} from "@stellar/stellar-sdk";
import { describe, expect, it } from "vitest";
import { signDemoXdr, WalletError } from "@/lib/wallet";

const keypair = Keypair.random();
const other = Keypair.random();
const networkPassphrase = Networks.TESTNET;

function buildTransaction() {
  const account = new Account(keypair.publicKey(), "1");
  return new TransactionBuilder(account, { fee: BASE_FEE, networkPassphrase })
    .addOperation(Operation.manageData({ name: "kendali-demo", value: "1" }))
    .setTimeout(30)
    .build();
}

describe("demo wallet signing", () => {
  it("signs a testnet transaction with the stored demo key", async () => {
    const transaction = buildTransaction();
    const signed = await signDemoXdr(transaction.toXDR(), keypair.secret(), {
      networkPassphrase,
      address: keypair.publicKey(),
    });

    const parsed = TransactionBuilder.fromXDR(signed, networkPassphrase);
    expect(parsed.signatures).toHaveLength(1);
    expect(signed).not.toBe(transaction.toXDR());
  });

  it("rejects a signer for a different account", async () => {
    await expect(
      signDemoXdr(buildTransaction().toXDR(), keypair.secret(), {
        networkPassphrase,
        address: other.publicKey(),
      }),
    ).rejects.toSatisfy((error: unknown) => {
      expect(error).toBeInstanceOf(WalletError);
      expect((error as WalletError).code).toBe("WALLET_ACCOUNT_MISMATCH");
      return true;
    });
  });

  it("refuses to sign non-testnet transactions", async () => {
    await expect(
      signDemoXdr(buildTransaction().toXDR(), keypair.secret(), {
        networkPassphrase: Networks.PUBLIC,
        address: keypair.publicKey(),
      }),
    ).rejects.toSatisfy((error: unknown) => {
      expect(error).toBeInstanceOf(WalletError);
      expect((error as WalletError).code).toBe("DEMO_TESTNET_ONLY");
      return true;
    });
  });

  it("rejects an invalid transaction envelope explicitly", async () => {
    await expect(
      signDemoXdr("not-a-transaction", keypair.secret(), {
        networkPassphrase,
        address: keypair.publicKey(),
      }),
    ).rejects.toSatisfy((error: unknown) => {
      expect(error).toBeInstanceOf(WalletError);
      expect((error as WalletError).code).toBe("WALLET_SIGN_FAILED");
      return true;
    });
  });

  it("rejects an invalid stored secret explicitly", async () => {
    await expect(
      signDemoXdr(buildTransaction().toXDR(), "SINVALID", {
        networkPassphrase,
        address: keypair.publicKey(),
      }),
    ).rejects.toSatisfy((error: unknown) => {
      expect(error).toBeInstanceOf(WalletError);
      expect((error as WalletError).code).toBe("DEMO_WALLET_MISSING");
      return true;
    });
  });
});
