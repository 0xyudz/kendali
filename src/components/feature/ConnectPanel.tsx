"use client";

import { ArrowRight, CheckCircle2, LogOut, ShieldCheck, Wallet } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { Alert } from "@/components/ui/Alert";
import { Badge } from "@/components/ui/Badge";
import { Button, buttonClasses } from "@/components/ui/Button";
import { CopyButton } from "@/components/ui/CopyButton";
import { apiFetch, ApiError, errorMessage } from "@/lib/api";
import type { PublicConfigDTO } from "@/lib/dto";
import { shortenAddress } from "@/lib/format";
import { connectWallet, signWithWallet } from "@/lib/wallet";

interface AuthChallengeResult {
  challengeId: string;
  xdr: string;
  networkPassphrase: string;
  expiresAt: string;
}

type ConnectStage = "idle" | "connecting" | "signing" | "verifying";

const STAGE_LABEL: Record<Exclude<ConnectStage, "idle">, string> = {
  connecting: "Connecting to your Stellar wallet…",
  signing: "Waiting for your signature on the sign-in challenge…",
  verifying: "Verifying the signature and opening your workspace…",
};

interface ConnectPanelProps {
  config: PublicConfigDTO;
  initialAddress: string | null;
}

export function ConnectPanel({ config, initialAddress }: ConnectPanelProps) {
  const router = useRouter();
  const [signedInAddress, setSignedInAddress] = useState<string | null>(initialAddress);
  const [stage, setStage] = useState<ConnectStage>("idle");
  const [error, setError] = useState<string | null>(null);
  const [errorCode, setErrorCode] = useState<string | null>(null);
  const [walletAddress, setWalletAddress] = useState<string | null>(null);
  const [signingOut, setSigningOut] = useState(false);

  const busy = stage !== "idle";

  async function handleConnect() {
    setError(null);
    setErrorCode(null);
    try {
      setStage("connecting");
      const wallet = await connectWallet();
      setWalletAddress(wallet.address);

      if (wallet.networkPassphrase !== config.networkPassphrase) {
        setErrorCode("WRONG_NETWORK");
        setError(
          `Your wallet is on ${wallet.network || "a different network"}, but Kendali is configured for ${config.network}. Switch your wallet to ${config.network} and try again.`,
        );
        setStage("idle");
        return;
      }

      const challenge = await apiFetch<AuthChallengeResult>("/api/auth/challenge", {
        method: "POST",
        body: { address: wallet.address },
      });

      setStage("signing");
      const signedXdr = await signWithWallet(challenge.xdr, {
        networkPassphrase: challenge.networkPassphrase,
        address: wallet.address,
      });

      setStage("verifying");
      const verified = await apiFetch<{ address: string }>("/api/auth/verify", {
        method: "POST",
        body: { challengeId: challenge.challengeId, signedXdr },
      });

      setSignedInAddress(verified.address);
      setStage("idle");
      router.push("/treasury");
      router.refresh();
    } catch (caught) {
      if (caught instanceof ApiError) setErrorCode(caught.code);
      setError(errorMessage(caught));
      setStage("idle");
    }
  }

  async function handleSignOut() {
    setSigningOut(true);
    setError(null);
    try {
      await apiFetch("/api/auth/logout", { method: "POST" });
      setSignedInAddress(null);
      setWalletAddress(null);
      router.refresh();
    } catch (caught) {
      setError(errorMessage(caught));
    } finally {
      setSigningOut(false);
    }
  }

  const testnet = config.network === "testnet";

  return (
    <div className="rounded-xl border border-ink bg-canvas p-6">
      <div className="flex items-center justify-between gap-3">
        <div className="flex items-center gap-3">
          <span className="flex h-11 w-11 items-center justify-center rounded-full bg-primary text-ink" aria-hidden="true">
            <Wallet className="h-5 w-5" />
          </span>
          <div>
            <p className="text-base font-semibold leading-6 text-ink">
              {signedInAddress ? "Wallet connected" : "Connect your wallet"}
            </p>
            <p className="text-sm leading-5 text-body">
              {signedInAddress ? "You are signed in to Kendali." : "Varial wallet · Stellar"}
            </p>
          </div>
        </div>
        <Badge tone={testnet ? "lime" : "dark"}>{config.network}</Badge>
      </div>

      {signedInAddress ? (
        <div className="mt-6 space-y-4">
          <div className="rounded-lg bg-canvas-soft p-4">
            <p className="text-xs font-semibold uppercase tracking-[0.12em] text-body">Signed in as</p>
            <div className="mt-1.5 flex items-center justify-between gap-3">
              <p className="break-all font-mono text-sm text-ink">{signedInAddress}</p>
              <CopyButton value={signedInAddress} label="Copy address" />
            </div>
          </div>
          <div className="flex flex-col gap-3">
            <Link href="/treasury" className={buttonClasses("primary", "md", "w-full")}>
              Open treasury
              <ArrowRight className="h-4 w-4" aria-hidden="true" />
            </Link>
            <Button variant="tertiary" onClick={handleSignOut} loading={signingOut}>
              <LogOut className="h-4 w-4" aria-hidden="true" />
              Sign out
            </Button>
          </div>
        </div>
      ) : (
        <div className="mt-6 space-y-4">
          <p className="text-base leading-6 text-body">
            Sign in with your Stellar wallet. Kendali never asks for your secret key — your wallet
            signs a zero-value challenge that is never submitted to the network.
          </p>
          <Button className="w-full" onClick={handleConnect} loading={busy}>
            {busy ? STAGE_LABEL[stage as Exclude<ConnectStage, "idle">] : "Connect Stellar wallet"}
            {!busy ? <ArrowRight className="h-4 w-4" aria-hidden="true" /> : null}
          </Button>
          {error ? (
            <Alert tone="error" title="Could not sign in">
              <p>{error}</p>
              {errorCode === "ACCOUNT_NOT_FUNDED" && testnet && walletAddress ? (
                <p className="mt-2">
                  <a
                    className="font-semibold underline underline-offset-4"
                    href={`https://friendbot.stellar.org/?addr=${encodeURIComponent(walletAddress)}`}
                    target="_blank"
                    rel="noopener noreferrer"
                  >
                    Fund {shortenAddress(walletAddress)} with testnet XLM via Friendbot
                  </a>
                </p>
              ) : null}
            </Alert>
          ) : null}
          {busy ? (
            <p className="text-sm leading-5 text-body" role="status">
              {STAGE_LABEL[stage as Exclude<ConnectStage, "idle">]}
            </p>
          ) : null}
        </div>
      )}

      <div className="mt-6 space-y-3 border-t border-ink/10 pt-5 text-sm leading-5 text-body">
        <div className="flex items-start gap-2">
          <ShieldCheck className="mt-0.5 h-4 w-4 shrink-0 text-positive" aria-hidden="true" />
          <p>Policies and spending limits are enforced by the Soroban treasury contract, not just this app.</p>
        </div>
        <div className="flex items-start gap-2">
          <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-positive" aria-hidden="true" />
          <p>
            Factory contract{" "}
            <span className="font-mono text-xs text-ink">{shortenAddress(config.factoryContractId, 6, 6)}</span>
          </p>
        </div>
        <div className="flex items-start gap-2">
          <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-positive" aria-hidden="true" />
          <p>
            No wallet yet? Install the Varial browser extension, switch it to {config.network}, and reload this page.
          </p>
        </div>
      </div>
    </div>
  );
}
