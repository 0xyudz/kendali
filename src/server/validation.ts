import { z } from "zod";

export const amountStringSchema = z
  .string()
  .trim()
  .min(1, "Amount is required.")
  .max(40, "Amount is too long.");

export const addressStringSchema = z
  .string()
  .trim()
  .min(1, "A Stellar address is required.")
  .max(100, "Address is too long.");

export const policyInputSchema = z.object({
  perTxLimit: amountStringSchema,
  dailyLimit: amountStringSchema,
  approvalThreshold: amountStringSchema,
  startHour: z.number().int().min(0).max(23),
  endHour: z.number().int().min(1).max(24),
  allowedRecipients: z.array(addressStringSchema).max(50).default([]),
  active: z.boolean().default(true),
});

export const createTreasurySchema = policyInputSchema.extend({
  assetCode: z.string().trim().min(1).max(12),
});

export const depositSchema = z.object({ amount: amountStringSchema });

export const withdrawSchema = z.object({
  to: addressStringSchema,
  amount: amountStringSchema,
});

export const setPausedSchema = z.object({ paused: z.boolean() });

export const authChallengeSchema = z.object({ address: z.string().trim().min(1).max(100) });

export const authVerifySchema = z.object({
  challengeId: z.string().trim().min(1).max(100),
  signedXdr: z.string().trim().min(10).max(20_000),
});

export const submitActionSchema = z.object({
  signedXdr: z.string().trim().min(10).max(50_000),
});

export const paymentCreateSchema = z.object({
  recipient: addressStringSchema,
  amount: amountStringSchema,
  description: z.string().trim().min(1).max(140),
  invoiceReference: z.string().trim().max(120).nullable().optional(),
  idempotencyKey: z.string().trim().max(100).nullable().optional(),
  source: z.enum(["OWNER", "AI"]).default("OWNER"),
});

export const paymentPreviewSchema = z.object({
  recipient: addressStringSchema,
  amount: amountStringSchema,
});

export const paymentRejectSchema = z.object({
  reason: z.string().trim().max(300).nullable().optional(),
});

export const allocationRuleInputSchema = z.object({
  label: z.string().trim().min(1).max(80),
  destination: addressStringSchema,
  percent: z.string().trim().min(1).max(12),
});

export const allocationRulesSchema = z.object({
  rules: z.array(allocationRuleInputSchema).min(1).max(20),
});

export const allocationAmountSchema = z.object({ amount: amountStringSchema });

export const registerAgentSchema = z.object({
  name: z.string().trim().min(1).max(60),
  stellarAddress: addressStringSchema,
  perTxLimit: amountStringSchema,
  dailyLimit: amountStringSchema,
  canExecute: z.boolean().default(true),
});

export const updateAgentSchema = z
  .object({
    name: z.string().trim().min(1).max(60).optional(),
    perTxLimit: amountStringSchema.optional(),
    dailyLimit: amountStringSchema.optional(),
    canExecute: z.boolean().optional(),
  })
  .refine((value) => Object.keys(value).length > 0, {
    message: "Provide at least one field to update.",
  });

export const agentPaymentCreateSchema = z.object({
  recipient: addressStringSchema,
  amount: amountStringSchema,
  description: z.string().trim().min(1).max(140),
  invoiceReference: z.string().trim().max(120).nullable().optional(),
  idempotencyKey: z.string().trim().max(100).nullable().optional(),
});
