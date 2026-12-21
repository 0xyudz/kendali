import { StrKey } from "@stellar/stellar-sdk";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { PAYMENT_SOURCE, PAYMENT_STATUS } from "@/domain/payment";
import { AppError } from "@/server/http";

const mocks = vi.hoisted(() => ({
  paymentFindUnique: vi.fn(),
  paymentCreate: vi.fn(),
  requireTreasury: vi.fn(),
  readPolicyState: vi.fn(),
  toPolicyDTO: vi.fn(),
  readAgentState: vi.fn(),
  readChainStateSafe: vi.fn(),
  toTreasuryDTO: vi.fn(),
  markExpired: vi.fn(),
  parsePayload: vi.fn(),
  prepareAction: vi.fn(),
  preparedActionToDTO: vi.fn(),
}));

vi.mock("@/server/db", () => ({
  prisma: {
    payment: {
      findUnique: mocks.paymentFindUnique,
      create: mocks.paymentCreate,
    },
  },
}));

vi.mock("@/server/stellar/reads", () => ({
  readPolicyState: mocks.readPolicyState,
  toPolicyDTO: mocks.toPolicyDTO,
  readAgentState: mocks.readAgentState,
}));

vi.mock("@/server/services/treasury-service", () => ({
  requireTreasury: mocks.requireTreasury,
  readChainStateSafe: mocks.readChainStateSafe,
  toTreasuryDTO: mocks.toTreasuryDTO,
}));

vi.mock("@/server/services/action-service", () => ({
  markExpired: mocks.markExpired,
  parsePayload: mocks.parsePayload,
  prepareAction: mocks.prepareAction,
  preparedActionToDTO: mocks.preparedActionToDTO,
}));

import { createOwnerPayment } from "@/server/services/payment-service";

const TOKEN = 10_000_000n;
const OWNER = StrKey.encodeEd25519PublicKey(Buffer.alloc(32, 11));
const RECIPIENT = StrKey.encodeEd25519PublicKey(Buffer.alloc(32, 22));
const OTHER_RECIPIENT = StrKey.encodeEd25519PublicKey(Buffer.alloc(32, 33));
const CONTRACT_ID = StrKey.encodeContract(Buffer.alloc(32, 44));

const TREASURY = {
  id: "treasury-1",
  ownerAddress: OWNER,
  contractId: CONTRACT_ID,
  assetCode: "USDC",
};

interface PolicyOverrides {
  perTxLimit?: bigint;
  dailyLimit?: bigint;
  approvalThreshold?: bigint;
  startHour?: number;
  endHour?: number;
  allowedRecipients?: string[];
  active?: boolean;
}

function onchainPolicy(overrides: PolicyOverrides = {}) {
  return {
    perTxLimit: 100n * TOKEN,
    dailyLimit: 500n * TOKEN,
    approvalThreshold: 250n * TOKEN,
    startHour: 0,
    endHour: 24,
    allowedRecipients: [] as string[],
    active: true,
    ...overrides,
  };
}

function policyReadResult(policyOverrides: PolicyOverrides = {}, paused = false, dailySpent = 0n) {
  return { policy: onchainPolicy(policyOverrides), paused, dailySpent };
}

function storedPayment(data: Record<string, any>) {
  return {
    id: "payment-1",
    agentId: null,
    txHash: null,
    failureReason: null,
    approvedAt: null,
    submittedAt: null,
    executedAt: null,
    createdAt: new Date("2026-12-21T10:00:00.000Z"),
    ...data,
    agent: null,
    receipt: null,
  };
}

function violationCodes(error: AppError): string[] {
  const details = error.details as { violations?: Array<{ code: string }> } | undefined;
  return (details?.violations ?? []).map((violation) => violation.code);
}

async function captureAppError(promise: Promise<unknown>): Promise<AppError> {
  try {
    await promise;
  } catch (error) {
    expect(error).toBeInstanceOf(AppError);
    return error as AppError;
  }
  throw new Error("Expected the call to reject with AppError");
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.requireTreasury.mockResolvedValue(TREASURY);
  mocks.paymentFindUnique.mockResolvedValue(null);
  mocks.readPolicyState.mockResolvedValue(policyReadResult());
  mocks.toPolicyDTO.mockImplementation(
    (
      policy: ReturnType<typeof onchainPolicy>,
      paused: boolean,
      dailySpent: bigint,
    ) => ({
      perTxLimitStroops: policy.perTxLimit.toString(),
      dailyLimitStroops: policy.dailyLimit.toString(),
      approvalThresholdStroops: policy.approvalThreshold.toString(),
      startHour: policy.startHour,
      endHour: policy.endHour,
      allowedRecipients: policy.allowedRecipients,
      active: policy.active,
      paused,
      dailySpentStroops: dailySpent.toString(),
    }),
  );
  mocks.paymentCreate.mockImplementation(async ({ data }: { data: Record<string, any> }) =>
    storedPayment(data),
  );
});

describe("AI-sourced payment proposals", () => {
  it("always start as PENDING_APPROVAL below the approval threshold and never prepare execution", async () => {
    const result = await createOwnerPayment(OWNER, {
      recipient: RECIPIENT,
      amount: "10",
      description: "Landing page design - INV-1042",
      invoiceReference: "INV-1042",
      source: "AI",
    });

    expect(result.idempotent).toBe(false);
    expect(result.payment.status).toBe(PAYMENT_STATUS.PENDING_APPROVAL);
    expect(result.payment.source).toBe(PAYMENT_SOURCE.AI);
    expect(result.payment.amountStroops).toBe((10n * TOKEN).toString());
    expect(result.payment.approvedAt).toBeNull();

    expect(mocks.paymentCreate).toHaveBeenCalledTimes(1);
    const createArgs = mocks.paymentCreate.mock.calls[0][0];
    expect(createArgs.data.status).toBe("PENDING_APPROVAL");
    expect(createArgs.data.source).toBe(PAYMENT_SOURCE.AI);
    expect(createArgs.data.createdByAddress).toBe(OWNER);
    expect(createArgs.data.recipient).toBe(RECIPIENT);
    expect(createArgs.data.amount).toBe((10n * TOKEN).toString());

    const snapshot = JSON.parse(createArgs.data.policySnapshot);
    expect(snapshot.allowed).toBe(true);
    expect(snapshot.requiresOwnerApproval).toBe(false);

    expect(mocks.prepareAction).not.toHaveBeenCalled();
    expect(mocks.readAgentState).not.toHaveBeenCalled();
    expect(mocks.readChainStateSafe).not.toHaveBeenCalled();
  });

  it("owner-sourced payments below the threshold are approved without AI review", async () => {
    const result = await createOwnerPayment(OWNER, {
      recipient: RECIPIENT,
      amount: "10",
      description: "Owner payment",
      source: "OWNER",
    });

    expect(result.payment.status).toBe(PAYMENT_STATUS.APPROVED);
    expect(result.payment.source).toBe(PAYMENT_SOURCE.OWNER);
    expect(mocks.paymentCreate.mock.calls[0][0].data.status).toBe("APPROVED");
    expect(mocks.prepareAction).not.toHaveBeenCalled();
  });

  it("owner-sourced payments at the approval threshold start as PENDING_APPROVAL", async () => {
    mocks.readPolicyState.mockResolvedValue(
      policyReadResult({ perTxLimit: 300n * TOKEN }),
    );

    const result = await createOwnerPayment(OWNER, {
      recipient: RECIPIENT,
      amount: "250",
      description: "At threshold",
    });

    expect(result.payment.status).toBe(PAYMENT_STATUS.PENDING_APPROVAL);
    const snapshot = JSON.parse(mocks.paymentCreate.mock.calls[0][0].data.policySnapshot);
    expect(snapshot.requiresOwnerApproval).toBe(true);
    expect(mocks.prepareAction).not.toHaveBeenCalled();
  });

  it("reject AI proposals above the per-transaction limit before creating any row", async () => {
    const error = await captureAppError(
      createOwnerPayment(OWNER, {
        recipient: RECIPIENT,
        amount: "150",
        description: "Too large",
        source: "AI",
      }),
    );

    expect(error.status).toBe(422);
    expect(error.code).toBe("PAYMENT_NOT_ALLOWED");
    expect(violationCodes(error)).toContain("PER_TX_LIMIT");
    expect(mocks.paymentCreate).not.toHaveBeenCalled();
    expect(mocks.prepareAction).not.toHaveBeenCalled();
  });

  it("reject AI proposals to recipients outside the allowlist before creating any row", async () => {
    mocks.readPolicyState.mockResolvedValue(
      policyReadResult({ allowedRecipients: [OTHER_RECIPIENT] }),
    );

    const error = await captureAppError(
      createOwnerPayment(OWNER, {
        recipient: RECIPIENT,
        amount: "10",
        description: "Not allowlisted",
        source: "AI",
      }),
    );

    expect(error.status).toBe(422);
    expect(error.code).toBe("PAYMENT_NOT_ALLOWED");
    expect(violationCodes(error)).toContain("RECIPIENT_NOT_ALLOWED");
    expect(mocks.paymentCreate).not.toHaveBeenCalled();
    expect(mocks.prepareAction).not.toHaveBeenCalled();
  });

  it("reject AI proposals when the policy is inactive or the treasury is paused", async () => {
    mocks.readPolicyState.mockResolvedValueOnce(policyReadResult({ active: false }));
    const inactive = await captureAppError(
      createOwnerPayment(OWNER, {
        recipient: RECIPIENT,
        amount: "10",
        description: "Inactive policy",
        source: "AI",
      }),
    );
    expect(inactive.code).toBe("PAYMENT_NOT_ALLOWED");
    expect(violationCodes(inactive)).toContain("POLICY_INACTIVE");

    mocks.readPolicyState.mockResolvedValueOnce(policyReadResult({}, true));
    const paused = await captureAppError(
      createOwnerPayment(OWNER, {
        recipient: RECIPIENT,
        amount: "10",
        description: "Paused treasury",
        source: "AI",
      }),
    );
    expect(paused.code).toBe("PAYMENT_NOT_ALLOWED");
    expect(violationCodes(paused)).toContain("TREASURY_PAUSED");

    expect(mocks.paymentCreate).not.toHaveBeenCalled();
    expect(mocks.prepareAction).not.toHaveBeenCalled();
  });

  it("reject AI proposals that exceed the remaining daily limit", async () => {
    mocks.readPolicyState.mockResolvedValue(policyReadResult({}, false, 495n * TOKEN));

    const error = await captureAppError(
      createOwnerPayment(OWNER, {
        recipient: RECIPIENT,
        amount: "10",
        description: "Daily limit exceeded",
        source: "AI",
      }),
    );

    expect(error.status).toBe(422);
    expect(error.code).toBe("PAYMENT_NOT_ALLOWED");
    expect(violationCodes(error)).toContain("DAILY_LIMIT");
    expect(mocks.paymentCreate).not.toHaveBeenCalled();
    expect(mocks.prepareAction).not.toHaveBeenCalled();
  });
});
