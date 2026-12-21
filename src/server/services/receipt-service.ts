import { randomBytes } from "node:crypto";
import type { Receipt } from "@prisma/client";
import type {
  AllocationShareDTO,
  PublicReceiptDTO,
  ReceiptDTO,
  ReceiptsPageData,
} from "@/lib/dto";
import { explorerTxUrl, getConfig } from "../config";
import { prisma } from "../db";
import { AppError, notFound } from "../http";
import { getHorizonServer, getRpcServer, rpcUnavailable } from "../stellar/client";
import { requireTreasury } from "./treasury-service";

type ReceiptKind = ReceiptDTO["kind"];

function parseMetadata(raw: string | null): Record<string, unknown> | null {
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === "object" && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : null;
  } catch {
    return null;
  }
}

function receiptKind(metadata: Record<string, unknown> | null): ReceiptKind {
  const kind = metadata?.kind;
  if (
    kind === "PAYMENT" ||
    kind === "DEPOSIT" ||
    kind === "WITHDRAWAL" ||
    kind === "ALLOCATION"
  ) {
    return kind;
  }
  return "OTHER";
}

export function toReceiptDTO(row: Receipt): ReceiptDTO {
  const metadata = parseMetadata(row.metadata);
  return {
    id: row.id,
    txHash: row.txHash,
    ledger: row.ledger,
    sender: row.sender,
    recipient: row.recipient,
    amountStroops: row.amount,
    assetCode: row.assetCode,
    memo: row.memo,
    status: row.status,
    metadata,
    shareToken: row.shareToken,
    verifiedAt: row.verifiedAt?.toISOString() ?? null,
    createdAt: row.createdAt.toISOString(),
    explorerUrl: explorerTxUrl(row.txHash),
    paymentId: row.paymentId,
    kind: receiptKind(metadata),
  };
}

export async function getReceiptsPageData(ownerAddress: string): Promise<ReceiptsPageData> {
  const treasury = await prisma.treasury.findUnique({ where: { ownerAddress } });
  if (!treasury) {
    return { receipts: [] };
  }
  const rows = await prisma.receipt.findMany({
    where: { treasuryId: treasury.id },
    orderBy: { createdAt: "desc" },
    take: 200,
  });
  return { receipts: rows.map(toReceiptDTO) };
}

export async function getReceiptForOwner(ownerAddress: string, receiptId: string): Promise<Receipt> {
  const treasury = await requireTreasury(ownerAddress);
  const receipt = await prisma.receipt.findFirst({
    where: { id: receiptId, treasuryId: treasury.id },
  });
  if (!receipt) {
    throw notFound("RECEIPT_NOT_FOUND", "This receipt was not found.");
  }
  return receipt;
}

export async function getReceiptPageData(
  ownerAddress: string,
  receiptId: string,
): Promise<ReceiptDTO | null> {
  const treasury = await prisma.treasury.findUnique({ where: { ownerAddress } });
  if (!treasury) return null;
  const receipt = await prisma.receipt.findFirst({
    where: { id: receiptId, treasuryId: treasury.id },
  });
  return receipt ? toReceiptDTO(receipt) : null;
}

export async function shareReceipt(
  ownerAddress: string,
  receiptId: string,
): Promise<{ shareToken: string; path: string }> {
  const receipt = await getReceiptForOwner(ownerAddress, receiptId);
  let shareToken = receipt.shareToken;
  if (!shareToken) {
    shareToken = randomBytes(24).toString("base64url");
    await prisma.receipt.update({
      where: { id: receipt.id },
      data: { shareToken },
    });
  }
  return { shareToken, path: `/r/${shareToken}` };
}

export async function unshareReceipt(ownerAddress: string, receiptId: string): Promise<void> {
  const receipt = await getReceiptForOwner(ownerAddress, receiptId);
  await prisma.receipt.update({
    where: { id: receipt.id },
    data: { shareToken: null },
  });
}

export interface VerifyReceiptResult {
  verified: boolean;
  status: "SUCCESS" | "FAILED" | "NOT_FOUND";
  ledger: number | null;
  source: "rpc" | "horizon" | null;
  verifiedAt: string | null;
  message: string;
}

/**
 * Re-checks a receipt against the Stellar network. RPC is queried first; when
 * the transaction has aged out of the RPC retention window, Horizon (full
 * history) is used as the authoritative fallback.
 */
export async function verifyReceipt(
  ownerAddress: string,
  receiptId: string,
): Promise<VerifyReceiptResult> {
  const receipt = await getReceiptForOwner(ownerAddress, receiptId);
  let status: VerifyReceiptResult["status"] = "NOT_FOUND";
  let ledger: number | null = null;
  let source: VerifyReceiptResult["source"] = null;

  try {
    const rpcResult = await getRpcServer().getTransaction(receipt.txHash);
    if (rpcResult.status === "SUCCESS") {
      status = "SUCCESS";
      ledger = rpcResult.ledger;
      source = "rpc";
    } else if (rpcResult.status === "FAILED") {
      status = "FAILED";
      source = "rpc";
    }
  } catch (error) {
    throw rpcUnavailable(error);
  }

  if (status === "NOT_FOUND") {
    try {
      const horizonTx = await getHorizonServer().transactions().transaction(receipt.txHash).call();
      if (horizonTx.successful) {
        status = "SUCCESS";
        ledger = horizonTx.ledger_attr;
        source = "horizon";
      } else {
        status = "FAILED";
        source = "horizon";
      }
    } catch (error) {
      const httpStatus = (error as { response?: { status?: number } })?.response?.status;
      if (httpStatus !== 404) {
        throw new AppError(
          503,
          "HORIZON_UNAVAILABLE",
          "Could not reach Stellar Horizon to verify this receipt. Try again shortly.",
        );
      }
    }
  }

  if (status === "SUCCESS") {
    const verifiedAt = new Date();
    await prisma.receipt.update({
      where: { id: receipt.id },
      data: {
        verifiedAt,
        ledger: receipt.ledger ?? ledger,
        status: "CONFIRMED",
      },
    });
    return {
      verified: true,
      status,
      ledger,
      source,
      verifiedAt: verifiedAt.toISOString(),
      message: `Confirmed in ledger ${ledger ?? "unknown"} on the Stellar network.`,
    };
  }

  if (status === "FAILED") {
    // The network is authoritative: persist the failure so the receipt record
    // cannot keep claiming a confirmed transaction. A receipt is only created
    // after ledger confirmation, so this is a data-integrity mismatch worth
    // recording rather than silently discarding.
    await prisma.receipt.update({
      where: { id: receipt.id },
      data: { status: "FAILED", verifiedAt: null },
    });
  }

  return {
    verified: false,
    status,
    ledger: null,
    source,
    verifiedAt: status === "FAILED" ? null : (receipt.verifiedAt?.toISOString() ?? null),
    message:
      status === "FAILED"
        ? "The network reports this transaction as failed."
        : "The transaction was not found on the configured Stellar network. Check that you are on the right network.",
  };
}

function parseDistributions(metadata: Record<string, unknown> | null): AllocationShareDTO[] | null {
  if (!metadata || metadata.kind !== "ALLOCATION") return null;
  const raw = metadata.distributions;
  if (!Array.isArray(raw)) return null;
  return raw
    .filter(
      (item): item is AllocationShareDTO =>
        Boolean(item) &&
        typeof (item as AllocationShareDTO).label === "string" &&
        typeof (item as AllocationShareDTO).destination === "string" &&
        typeof (item as AllocationShareDTO).bps === "number" &&
        typeof (item as AllocationShareDTO).amountStroops === "string",
    )
    .map((item) => ({
      label: item.label,
      destination: item.destination,
      bps: item.bps,
      amountStroops: item.amountStroops,
    }));
}

export async function getPublicReceipt(token: string): Promise<PublicReceiptDTO | null> {
  if (!/^[A-Za-z0-9_-]{16,64}$/.test(token)) return null;
  const receipt = await prisma.receipt.findUnique({ where: { shareToken: token } });
  if (!receipt) return null;
  const metadata = parseMetadata(receipt.metadata);
  return {
    txHash: receipt.txHash,
    ledger: receipt.ledger,
    sender: receipt.sender,
    recipient: receipt.recipient,
    amountStroops: receipt.amount,
    assetCode: receipt.assetCode,
    memo: receipt.memo,
    status: receipt.status,
    verifiedAt: receipt.verifiedAt?.toISOString() ?? null,
    createdAt: receipt.createdAt.toISOString(),
    explorerUrl: explorerTxUrl(receipt.txHash),
    network: getConfig().stellar.network,
    kind: receiptKind(metadata),
    distributions: parseDistributions(metadata),
  };
}
