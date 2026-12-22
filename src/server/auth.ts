import { randomBytes } from "node:crypto";
import { cookies } from "next/headers";
import { SignJWT, jwtVerify } from "jose";
import {
  BASE_FEE,
  Keypair,
  Memo,
  Operation,
  Transaction,
  TransactionBuilder,
} from "@stellar/stellar-sdk";
import { getConfig } from "./config";
import { prisma } from "./db";
import { AppError, badRequest, unauthorized } from "./http";
import { getHorizonServer, horizonUnavailable, networkPassphrase } from "./stellar/client";
import { isValidAccountAddress } from "@/domain/address";

export const SESSION_COOKIE = "kendali_session";
const SESSION_TTL_SECONDS = 7 * 24 * 60 * 60;
const CHALLENGE_TTL_SECONDS = 300;
const JWT_ISSUER = "kendali";
const JWT_AUDIENCE = "kendali-app";

export interface Session {
  address: string;
}

function secretKey(): Uint8Array {
  return new TextEncoder().encode(getConfig().sessionSecret);
}

export async function signSessionToken(address: string, epoch = 0): Promise<string> {
  return new SignJWT({ epoch })
    .setProtectedHeader({ alg: "HS256" })
    .setSubject(address)
    .setIssuer(JWT_ISSUER)
    .setAudience(JWT_AUDIENCE)
    .setIssuedAt()
    .setExpirationTime(`${SESSION_TTL_SECONDS}s`)
    .sign(secretKey());
}

export async function verifySessionToken(token: string): Promise<Session | null> {
  try {
    const { payload } = await jwtVerify(token, secretKey(), {
      issuer: JWT_ISSUER,
      audience: JWT_AUDIENCE,
      algorithms: ["HS256"],
    });
    if (typeof payload.sub !== "string" || !isValidAccountAddress(payload.sub)) {
      return null;
    }
    const tokenEpoch = typeof payload.epoch === "number" ? payload.epoch : 0;
    const user = await prisma.user.findUnique({
      where: { address: payload.sub },
      select: { sessionEpoch: true },
    });
    if (!user || user.sessionEpoch !== tokenEpoch) {
      return null;
    }
    return { address: payload.sub };
  } catch {
    return null;
  }
}

/**
 * Invalidates every session issued for this address by advancing its epoch.
 * Called on sign-out so a copied cookie stops working immediately.
 */
export async function revokeSessions(address: string): Promise<void> {
  await prisma.user.updateMany({
    where: { address },
    data: { sessionEpoch: { increment: 1 } },
  });
}

export async function getSession(): Promise<Session | null> {
  const store = await cookies();
  const token = store.get(SESSION_COOKIE)?.value;
  if (!token) return null;
  return verifySessionToken(token);
}

export async function requireSession(): Promise<Session> {
  const session = await getSession();
  if (!session) {
    throw unauthorized();
  }
  return session;
}

/**
 * Built per request, not at module load: reading the config here would make
 * every route that imports this module fail during `next build` whenever the
 * deployment has no environment variables yet.
 */
export function sessionCookieOptions() {
  return {
    httpOnly: true,
    sameSite: "lax" as const,
    secure: getConfig().appUrl.startsWith("https://"),
    path: "/",
    maxAge: SESSION_TTL_SECONDS,
  };
}

export interface AuthChallengeResult {
  challengeId: string;
  xdr: string;
  networkPassphrase: string;
  expiresAt: string;
}

/**
 * Creates a SEP-10-style sign-in challenge: a zero-value ManageData transaction
 * that is never submitted, signed by the wallet and verified server-side.
 */
export async function createAuthChallenge(addressInput: string): Promise<AuthChallengeResult> {
  const address = addressInput.trim();
  if (!isValidAccountAddress(address)) {
    throw badRequest("INVALID_ADDRESS", "Connect a valid Stellar account address (G...).");
  }

  let account;
  try {
    account = await getHorizonServer().loadAccount(address);
  } catch (error) {
    const status = (error as { response?: { status?: number } })?.response?.status;
    if (status === 404) {
      throw badRequest(
        "ACCOUNT_NOT_FUNDED",
        "This Stellar account does not exist on the configured network yet. Fund it with at least 1 XLM first.",
      );
    }
    throw horizonUnavailable(error);
  }

  const nonce = randomBytes(32).toString("hex");
  const now = Math.floor(Date.now() / 1000);
  const expiresAt = new Date((now + CHALLENGE_TTL_SECONDS) * 1000);

  const tx = new TransactionBuilder(account, {
    fee: BASE_FEE,
    networkPassphrase: networkPassphrase(),
    timebounds: { minTime: 0, maxTime: now + CHALLENGE_TTL_SECONDS },
  })
    .addOperation(
      Operation.manageData({
        name: "kendali_auth",
        value: nonce,
        source: address,
      }),
    )
    .addMemo(Memo.text("Kendali sign-in"))
    .build();

  await prisma.user.upsert({
    where: { address },
    create: { address },
    update: { lastSeenAt: new Date() },
  });

  const challenge = await prisma.authChallenge.create({
    data: { address, nonce, expiresAt },
  });

  return {
    challengeId: challenge.id,
    xdr: tx.toXDR(),
    networkPassphrase: networkPassphrase(),
    expiresAt: expiresAt.toISOString(),
  };
}

export interface VerifyAuthResult {
  address: string;
  token: string;
}

export async function verifyAuthChallenge(
  challengeId: string,
  signedXdr: string,
): Promise<VerifyAuthResult> {
  const challenge = await prisma.authChallenge.findUnique({ where: { id: challengeId } });
  if (!challenge) {
    throw badRequest("CHALLENGE_NOT_FOUND", "This sign-in request was not found. Start again.");
  }
  const now = new Date();
  if (challenge.consumedAt) {
    throw badRequest("CHALLENGE_USED", "This sign-in request was already used. Start again.");
  }
  if (challenge.expiresAt.getTime() <= now.getTime()) {
    throw badRequest("CHALLENGE_EXPIRED", "This sign-in request expired. Start again.");
  }

  let parsed: Transaction | import("@stellar/stellar-sdk").FeeBumpTransaction;
  try {
    parsed = TransactionBuilder.fromXDR(signedXdr, networkPassphrase());
  } catch {
    throw badRequest("INVALID_SIGNED_TRANSACTION", "The signed sign-in transaction could not be decoded.");
  }
  if (!(parsed instanceof Transaction)) {
    throw badRequest("INVALID_SIGNED_TRANSACTION", "Fee-bump transactions are not supported.");
  }
  if (parsed.source !== challenge.address) {
    throw badRequest("CHALLENGE_MISMATCH", "The signed transaction does not match this sign-in request.");
  }
  if (!parsed.timeBounds || Number(parsed.timeBounds.maxTime) <= Math.floor(now.getTime() / 1000)) {
    throw badRequest("CHALLENGE_EXPIRED", "This sign-in request expired. Start again.");
  }

  const ops = parsed.operations;
  if (ops.length !== 1) {
    throw badRequest("CHALLENGE_MISMATCH", "The signed transaction does not match this sign-in request.");
  }
  const op = ops[0];
  const opValue =
    op.type === "manageData"
      ? typeof op.value === "string"
        ? op.value
        : op.value
          ? Buffer.from(op.value).toString("utf8")
          : null
      : null;
  if (
    op.type !== "manageData" ||
    op.name !== "kendali_auth" ||
    opValue !== challenge.nonce ||
    (op.source && op.source !== challenge.address)
  ) {
    throw badRequest("CHALLENGE_MISMATCH", "The signed transaction does not match this sign-in request.");
  }

  let keypair: Keypair;
  try {
    keypair = Keypair.fromPublicKey(challenge.address);
  } catch {
    throw badRequest("INVALID_ADDRESS", "The sign-in address is invalid.");
  }
  const hash = Buffer.from(parsed.hash());
  const validSignature = parsed.signatures.some((signature) => {
    try {
      return keypair.verify(hash, signature.signature.toBytes());
    } catch {
      return false;
    }
  });
  if (!validSignature) {
    throw new AppError(
      401,
      "INVALID_SIGNATURE",
      "The transaction was not signed by the connected wallet for this network.",
    );
  }

  const consumed = await prisma.authChallenge.updateMany({
    where: { id: challenge.id, consumedAt: null, expiresAt: { gt: now } },
    data: { consumedAt: now },
  });
  if (consumed.count === 0) {
    throw badRequest("CHALLENGE_USED", "This sign-in request was already used. Start again.");
  }

  const user = await prisma.user.upsert({
    where: { address: challenge.address },
    create: { address: challenge.address, lastSeenAt: now },
    update: { lastSeenAt: now },
  });

  const token = await signSessionToken(challenge.address, user.sessionEpoch);
  return { address: challenge.address, token };
}
