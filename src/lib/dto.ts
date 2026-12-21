/**
 * Serializable data-transfer types shared between server components/services
 * and client components. All token amounts are integer stroops encoded as
 * decimal strings so values survive React serialization without precision loss.
 */

export interface AssetDTO {
  code: string;
  issuer: string | null;
  contractId: string;
}

export interface PublicConfigDTO {
  appUrl: string;
  network: string;
  networkPassphrase: string;
  rpcUrl: string;
  horizonUrl: string;
  explorerBase: string;
  factoryContractId: string;
  assets: AssetDTO[];
  aiConfigured: boolean;
  aiModel: string | null;
}

export interface PolicyDTO {
  perTxLimitStroops: string;
  dailyLimitStroops: string;
  approvalThresholdStroops: string;
  startHour: number;
  endHour: number;
  allowedRecipients: string[];
  active: boolean;
  paused: boolean;
  dailySpentStroops: string;
}

export interface AllocationRuleDTO {
  label: string;
  destination: string;
  bps: number;
}

export interface TreasuryDTO {
  id: string;
  contractId: string;
  ownerAddress: string;
  assetCode: string;
  assetIssuer: string | null;
  assetContractId: string;
  network: string;
  createdAt: string;
  explorerUrl: string;
}

export interface ChainStateDTO {
  balanceStroops: string;
  policy: PolicyDTO;
  allocationRules: AllocationRuleDTO[];
  fetchedAt: string;
}

export interface ActivityDTO {
  id: string;
  type: string;
  amountStroops: string;
  assetCode: string;
  counterparty: string;
  txHash: string;
  status: string;
  occurredAt: string;
  explorerUrl: string;
  receiptId: string | null;
  metadata: Record<string, unknown> | null;
}

export interface TreasuryPageData {
  treasury: TreasuryDTO | null;
  chain: ChainStateDTO | null;
  chainError: string | null;
  recentActivity: ActivityDTO[];
  agentsCount: number;
  activeAgentsCount: number;
  /** Soroban ledger TTL of the treasury contract instance, read from RPC. */
  ttl: ContractTtlStateDTO | null;
  ttlError: string | null;
  /**
   * A treasury deployment that is still waiting for a signature or ledger
   * confirmation. Lets the owner resume or reconcile it instead of starting a
   * second deployment that the single-flight claim would reject.
   */
  pendingAction: PendingActionDTO | null;
}

/**
 * How long the treasury contract's instance entry stays live on the network.
 * When it runs out the network archives the entry and every call fails until
 * it is restored.
 */
export interface ContractTtlStateDTO {
  archived: boolean;
  liveUntilLedgerSeq: number | null;
  latestLedger: number;
  remainingLedgers: number | null;
  remainingDays: number | null;
  needsRenewal: boolean;
  fetchedAt: string;
}

export interface PolicyViolationDTO {
  code: string;
  message: string;
}

export interface PolicyPreviewDTO {
  allowed: boolean;
  violations: PolicyViolationDTO[];
  requiresOwnerApproval: boolean;
  remainingTodayStroops: string;
  hourUtc: number;
  policy: PolicyDTO;
}

export interface PaymentPolicySnapshotDTO {
  policy: PolicyDTO;
  allowed: boolean;
  requiresOwnerApproval: boolean;
  violations: PolicyViolationDTO[];
  remainingTodayStroops: string;
  hourUtc: number;
  evaluatedAt: string;
  agentCanSelfExecute?: boolean | null;
  agentViolations?: PolicyViolationDTO[];
}

export type PaymentSourceDTO = "OWNER" | "AI" | "AGENT";
export type PaymentStatusDTO =
  | "DRAFT"
  | "PENDING_APPROVAL"
  | "APPROVED"
  | "SUBMITTED"
  | "CONFIRMED"
  | "FAILED"
  | "REJECTED"
  | "EXPIRED";

/**
 * A prepared action that has not reached a terminal status yet. Shared by the
 * treasury, allocation and payment pages so an action whose signature or ledger
 * confirmation was interrupted can always be resumed or reconciled.
 */
export interface PendingActionDTO {
  actionId: string;
  hash: string;
  xdr: string;
  status: "PREPARED" | "SUBMITTING" | "SUBMITTED";
  expiresAt: string;
  networkPassphrase: string;
  /**
   * Who must sign the prepared transaction. The owner dashboard cannot submit
   * an agent-prepared action: it can only show its status.
   */
  preparedBy: "OWNER" | "AGENT";
}

export interface PaymentDTO {
  id: string;
  recipient: string;
  amountStroops: string;
  assetCode: string;
  description: string;
  status: PaymentStatusDTO;
  source: PaymentSourceDTO;
  createdByAddress: string;
  agentId: string | null;
  agentName: string | null;
  invoiceReference: string | null;
  txHash: string | null;
  failureReason: string | null;
  approvedAt: string | null;
  submittedAt: string | null;
  executedAt: string | null;
  expiresAt: string | null;
  createdAt: string;
  explorerUrl: string | null;
  receiptId: string | null;
  policySnapshot: PaymentPolicySnapshotDTO | null;
  /**
   * The in-flight prepared/submitted PAY action for this proposal, when one
   * exists. Lets the UI resume signing or reconcile an action whose result was
   * not observed (for example after a page reload).
   */
  pendingAction: PendingActionDTO | null;
}

export interface PaymentsPageData {
  payments: PaymentDTO[];
  policy: PolicyDTO | null;
  chainError: string | null;
  balanceStroops: string | null;
}

export interface PolicyVersionDTO {
  id: string;
  version: number;
  perTxLimitStroops: string;
  dailyLimitStroops: string;
  approvalThresholdStroops: string;
  startHour: number;
  endHour: number;
  allowedRecipients: string[];
  active: boolean;
  paused: boolean;
  txHash: string | null;
  createdBy: string;
  createdAt: string;
  explorerUrl: string | null;
}

export interface PoliciesPageData {
  policy: PolicyDTO | null;
  chainError: string | null;
  history: PolicyVersionDTO[];
}

export interface AllocationRuleSetDTO {
  id: string;
  version: number;
  rules: AllocationRuleDTO[];
  active: boolean;
  txHash: string | null;
  createdAt: string;
  explorerUrl: string | null;
}

export interface AllocationShareDTO {
  label: string;
  destination: string;
  bps: number;
  amountStroops: string;
}

export interface AllocationRunDTO {
  id: string;
  totalAmountStroops: string;
  assetCode: string;
  distributions: AllocationShareDTO[];
  status: string;
  txHash: string | null;
  failureReason: string | null;
  createdAt: string;
  confirmedAt: string | null;
  explorerUrl: string | null;
}

export interface AllocationPreviewDTO {
  totalAmountStroops: string;
  balanceStroops: string;
  sufficientBalance: boolean;
  distributions: AllocationShareDTO[];
}

export interface VerifyReceiptResultDTO {
  verified: boolean;
  status: "SUCCESS" | "FAILED" | "NOT_FOUND";
  ledger: number | null;
  source: "rpc" | "horizon" | null;
  verifiedAt: string | null;
  message: string;
}

export interface AllocationPageData {
  chainRules: AllocationRuleDTO[];
  chainError: string | null;
  ruleSets: AllocationRuleSetDTO[];
  runs: AllocationRunDTO[];
  balanceStroops: string | null;
  /**
   * An allocation execution that is still waiting for a signature or ledger
   * confirmation. Only one may be in flight per treasury, so the UI needs this
   * to resume or reconcile it instead of starting a second split.
   */
  pendingAction: PendingActionDTO | null;
}

export type AgentStatusDTO = "PENDING" | "ACTIVE" | "PAUSED" | "REVOKED";

export interface AgentOnchainDTO {
  active: boolean;
  canExecute: boolean;
  perTxLimitStroops: string;
  dailyLimitStroops: string;
  spentTodayStroops: string;
}

export interface AgentDTO {
  id: string;
  name: string;
  stellarAddress: string;
  status: AgentStatusDTO;
  perTxLimitStroops: string;
  dailyLimitStroops: string;
  canExecute: boolean;
  lastUsedAt: string | null;
  activatedAt: string | null;
  revokedAt: string | null;
  txHash: string | null;
  createdAt: string;
  explorerUrl: string | null;
  onchain: AgentOnchainDTO | null;
}

export interface AgentsPageData {
  agents: AgentDTO[];
  chainError: string | null;
}

export interface ReceiptDTO {
  id: string;
  txHash: string;
  ledger: number | null;
  sender: string;
  recipient: string;
  amountStroops: string;
  assetCode: string;
  memo: string | null;
  status: string;
  metadata: Record<string, unknown> | null;
  shareToken: string | null;
  verifiedAt: string | null;
  createdAt: string;
  explorerUrl: string;
  paymentId: string | null;
  kind: "PAYMENT" | "DEPOSIT" | "WITHDRAWAL" | "ALLOCATION" | "OTHER";
}

export interface ReceiptsPageData {
  receipts: ReceiptDTO[];
}

export interface PublicReceiptDTO {
  txHash: string;
  ledger: number | null;
  sender: string;
  recipient: string;
  amountStroops: string;
  assetCode: string;
  memo: string | null;
  status: string;
  verifiedAt: string | null;
  createdAt: string;
  explorerUrl: string;
  network: string;
  kind: "PAYMENT" | "DEPOSIT" | "WITHDRAWAL" | "ALLOCATION" | "OTHER";
  distributions: AllocationShareDTO[] | null;
}

export type ActionKindDTO =
  | "CREATE_TREASURY"
  | "DEPOSIT"
  | "WITHDRAW"
  | "PAY"
  | "UPDATE_POLICY"
  | "SET_PAUSED"
  | "SET_AGENT"
  | "REMOVE_AGENT"
  | "SET_ALLOCATION_RULES"
  | "CLEAR_ALLOCATION_RULES"
  | "EXECUTE_ALLOCATION"
  | "RENEW_TTL";

export type ActionStatusDTO =
  | "PREPARED"
  | "SUBMITTING"
  | "SUBMITTED"
  | "CONFIRMED"
  | "FAILED"
  | "EXPIRED";

export interface PreparedActionDTO {
  actionId: string;
  kind: ActionKindDTO;
  hash: string;
  xdr: string;
  expiresAt: string;
  networkPassphrase: string;
  summary?: string;
}

export interface ActionResultDTO {
  id: string;
  kind: ActionKindDTO;
  status: ActionStatusDTO;
  hash: string;
  txHash: string | null;
  error: string | null;
  explorerUrl: string | null;
  expiresAt: string;
  ledger?: number | null;
  result?: Record<string, unknown> | null;
}

export interface InvoiceLineItemDTO {
  description: string;
  quantity: number | null;
  unit_price: number | null;
  amount: string | null;
}

export interface InvoiceExtractionDTO {
  vendor_name: string | null;
  invoice_number: string | null;
  invoice_date: string | null;
  due_date: string | null;
  currency: string | null;
  line_items: InvoiceLineItemDTO[];
  subtotal: string | null;
  tax: string | null;
  total: string | null;
  payment_terms: string | null;
  payment_description: string | null;
  recipient_address: string | null;
  confidence: number;
  uncertain_fields: string[];
  notes: string | null;
}

export interface AiExtractionResponseDTO {
  extraction: InvoiceExtractionDTO;
  model: string;
}

export interface AgentProfileDTO {
  agent: AgentDTO;
  treasury: TreasuryDTO;
  chain: ChainStateDTO | null;
  chainError: string | null;
  onchainAgent: AgentOnchainDTO | null;
  onchainAgentError: string | null;
}
