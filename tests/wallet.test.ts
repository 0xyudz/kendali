import { describe, expect, it, vi } from "vitest";

/**
 * The wallet SDK only times out its connection probe: a signature request to a
 * missing or locked extension never settles. `signWithWallet` must therefore
 * fail explicitly instead of leaving the UI stuck on "waiting for your
 * signature" forever.
 */
const isConnected = vi.fn();
const signTransaction = vi.fn();

vi.mock("@stellar/varial-sdk", () => ({
  isConnected,
  signTransaction,
}));

import { WalletError, signWithWallet } from "@/lib/wallet";

const XDR = "AAAAAgAAAABtest";
const OPTIONS = {
  networkPassphrase: "Test SDF Network ; September 2015",
  address: "GA36W5UTLLPITWKFZZGQH6FNGG2B3VFG5MJN3G3HO3775B2WGGEBJDR4",
};

describe("signWithWallet", () => {
  it("fails explicitly when the extension is not reachable", async () => {
    isConnected.mockResolvedValue({ isConnected: false, error: null });
    signTransaction.mockReturnValue(new Promise(() => {}));

    await expect(signWithWallet(XDR, OPTIONS)).rejects.toSatisfy((error: unknown) => {
      expect(error).toBeInstanceOf(WalletError);
      expect((error as WalletError).code).toBe("WALLET_NOT_INSTALLED");
      return true;
    });
    expect(signTransaction).not.toHaveBeenCalled();
  });

  it("surfaces the extension's own connection error", async () => {
    isConnected.mockResolvedValue({ isConnected: false, error: { message: "Extension locked" } });
    signTransaction.mockReturnValue(new Promise(() => {}));

    await expect(signWithWallet(XDR, OPTIONS)).rejects.toSatisfy((error: unknown) => {
      expect((error as WalletError).code).toBe("WALLET_NOT_INSTALLED");
      expect((error as WalletError).message).toContain("Extension locked");
      return true;
    });
  });

  it("returns the signed transaction when the wallet approves", async () => {
    isConnected.mockResolvedValue({ isConnected: true });
    signTransaction.mockResolvedValue({
      signedTxXdr: "SIGNED_XDR",
      signerAddress: OPTIONS.address,
    });

    await expect(signWithWallet(XDR, OPTIONS)).resolves.toBe("SIGNED_XDR");
    expect(signTransaction).toHaveBeenCalledWith(XDR, {
      networkPassphrase: OPTIONS.networkPassphrase,
      address: OPTIONS.address,
    });
  });

  it("rejects a signature produced by a different account", async () => {
    isConnected.mockResolvedValue({ isConnected: true });
    signTransaction.mockResolvedValue({
      signedTxXdr: "SIGNED_XDR",
      signerAddress: "GBOWGRGEMT4EARTZ2AQOU5JARCZO7PSJ34CZIVJFCP3JLUCY3DB54SOV",
    });

    await expect(signWithWallet(XDR, OPTIONS)).rejects.toSatisfy((error: unknown) => {
      expect((error as WalletError).code).toBe("WALLET_ACCOUNT_MISMATCH");
      return true;
    });
  });

  it("rejects when the wallet returns no signed transaction", async () => {
    isConnected.mockResolvedValue({ isConnected: true });
    signTransaction.mockResolvedValue({ signedTxXdr: "", error: { message: "User declined" } });

    await expect(signWithWallet(XDR, OPTIONS)).rejects.toSatisfy((error: unknown) => {
      expect((error as WalletError).code).toBe("WALLET_SIGN_FAILED");
      expect((error as WalletError).message).toContain("User declined");
      return true;
    });
  });
});
