-- CreateTable
CREATE TABLE "User" (
    "address" TEXT NOT NULL PRIMARY KEY,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "lastSeenAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
);

-- CreateTable
CREATE TABLE "AuthChallenge" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "address" TEXT NOT NULL,
    "nonce" TEXT NOT NULL,
    "expiresAt" DATETIME NOT NULL,
    "consumedAt" DATETIME,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "AuthChallenge_address_fkey" FOREIGN KEY ("address") REFERENCES "User" ("address") ON DELETE CASCADE ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "Treasury" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "ownerAddress" TEXT NOT NULL,
    "contractId" TEXT NOT NULL,
    "assetCode" TEXT NOT NULL,
    "assetIssuer" TEXT,
    "assetContractId" TEXT NOT NULL,
    "network" TEXT NOT NULL,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "Treasury_ownerAddress_fkey" FOREIGN KEY ("ownerAddress") REFERENCES "User" ("address") ON DELETE CASCADE ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "PolicyVersion" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "treasuryId" TEXT NOT NULL,
    "version" INTEGER NOT NULL,
    "perTxLimit" TEXT NOT NULL,
    "dailyLimit" TEXT NOT NULL,
    "approvalThreshold" TEXT NOT NULL,
    "startHour" INTEGER NOT NULL,
    "endHour" INTEGER NOT NULL,
    "allowedRecipients" TEXT NOT NULL,
    "active" BOOLEAN NOT NULL,
    "paused" BOOLEAN NOT NULL DEFAULT false,
    "txHash" TEXT,
    "createdBy" TEXT NOT NULL,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "PolicyVersion_treasuryId_fkey" FOREIGN KEY ("treasuryId") REFERENCES "Treasury" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "Payment" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "treasuryId" TEXT NOT NULL,
    "onchainRef" TEXT NOT NULL,
    "recipient" TEXT NOT NULL,
    "amount" TEXT NOT NULL,
    "assetCode" TEXT NOT NULL,
    "description" TEXT NOT NULL,
    "status" TEXT NOT NULL,
    "source" TEXT NOT NULL,
    "createdByAddress" TEXT NOT NULL,
    "agentId" TEXT,
    "idempotencyKey" TEXT,
    "invoiceReference" TEXT,
    "policySnapshot" TEXT,
    "txHash" TEXT,
    "failureReason" TEXT,
    "approvedAt" DATETIME,
    "submittedAt" DATETIME,
    "executedAt" DATETIME,
    "expiresAt" DATETIME,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL,
    CONSTRAINT "Payment_treasuryId_fkey" FOREIGN KEY ("treasuryId") REFERENCES "Treasury" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "Payment_agentId_fkey" FOREIGN KEY ("agentId") REFERENCES "Agent" ("id") ON DELETE SET NULL ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "Activity" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "treasuryId" TEXT NOT NULL,
    "type" TEXT NOT NULL,
    "amount" TEXT NOT NULL,
    "assetCode" TEXT NOT NULL,
    "counterparty" TEXT NOT NULL,
    "txHash" TEXT NOT NULL,
    "status" TEXT NOT NULL,
    "occurredAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "metadata" TEXT,
    CONSTRAINT "Activity_treasuryId_fkey" FOREIGN KEY ("treasuryId") REFERENCES "Treasury" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "Receipt" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "treasuryId" TEXT NOT NULL,
    "paymentId" TEXT,
    "activityId" TEXT,
    "txHash" TEXT NOT NULL,
    "ledger" INTEGER,
    "sender" TEXT NOT NULL,
    "recipient" TEXT NOT NULL,
    "amount" TEXT NOT NULL,
    "assetCode" TEXT NOT NULL,
    "memo" TEXT,
    "status" TEXT NOT NULL,
    "metadata" TEXT,
    "shareToken" TEXT,
    "verifiedAt" DATETIME,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "Receipt_treasuryId_fkey" FOREIGN KEY ("treasuryId") REFERENCES "Treasury" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "Receipt_paymentId_fkey" FOREIGN KEY ("paymentId") REFERENCES "Payment" ("id") ON DELETE SET NULL ON UPDATE CASCADE,
    CONSTRAINT "Receipt_activityId_fkey" FOREIGN KEY ("activityId") REFERENCES "Activity" ("id") ON DELETE SET NULL ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "Agent" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "treasuryId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "stellarAddress" TEXT NOT NULL,
    "apiKeyHash" TEXT NOT NULL,
    "status" TEXT NOT NULL,
    "perTxLimit" TEXT NOT NULL,
    "dailyLimit" TEXT NOT NULL,
    "canExecute" BOOLEAN NOT NULL DEFAULT false,
    "canAllocate" BOOLEAN NOT NULL DEFAULT false,
    "lastUsedAt" DATETIME,
    "activatedAt" DATETIME,
    "revokedAt" DATETIME,
    "txHash" TEXT,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "Agent_treasuryId_fkey" FOREIGN KEY ("treasuryId") REFERENCES "Treasury" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "AllocationRuleSet" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "treasuryId" TEXT NOT NULL,
    "version" INTEGER NOT NULL,
    "rules" TEXT NOT NULL,
    "active" BOOLEAN NOT NULL DEFAULT true,
    "txHash" TEXT,
    "createdBy" TEXT NOT NULL,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "AllocationRuleSet_treasuryId_fkey" FOREIGN KEY ("treasuryId") REFERENCES "Treasury" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "AllocationRun" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "treasuryId" TEXT NOT NULL,
    "ruleSetId" TEXT NOT NULL,
    "onchainRef" TEXT NOT NULL,
    "totalAmount" TEXT NOT NULL,
    "assetCode" TEXT NOT NULL,
    "distributions" TEXT NOT NULL,
    "status" TEXT NOT NULL,
    "txHash" TEXT,
    "failureReason" TEXT,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "confirmedAt" DATETIME,
    CONSTRAINT "AllocationRun_treasuryId_fkey" FOREIGN KEY ("treasuryId") REFERENCES "Treasury" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "AllocationRun_ruleSetId_fkey" FOREIGN KEY ("ruleSetId") REFERENCES "AllocationRuleSet" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "PreparedAction" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "treasuryId" TEXT,
    "ownerAddress" TEXT NOT NULL,
    "agentId" TEXT,
    "kind" TEXT NOT NULL,
    "payload" TEXT NOT NULL,
    "xdr" TEXT NOT NULL,
    "hash" TEXT NOT NULL,
    "network" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'PREPARED',
    "txHash" TEXT,
    "error" TEXT,
    "expiresAt" DATETIME NOT NULL,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "submittedAt" DATETIME,
    "confirmedAt" DATETIME,
    CONSTRAINT "PreparedAction_treasuryId_fkey" FOREIGN KEY ("treasuryId") REFERENCES "Treasury" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

-- CreateIndex
CREATE UNIQUE INDEX "AuthChallenge_nonce_key" ON "AuthChallenge"("nonce");

-- CreateIndex
CREATE INDEX "AuthChallenge_address_idx" ON "AuthChallenge"("address");

-- CreateIndex
CREATE INDEX "AuthChallenge_expiresAt_idx" ON "AuthChallenge"("expiresAt");

-- CreateIndex
CREATE UNIQUE INDEX "Treasury_ownerAddress_key" ON "Treasury"("ownerAddress");

-- CreateIndex
CREATE UNIQUE INDEX "Treasury_contractId_key" ON "Treasury"("contractId");

-- CreateIndex
CREATE INDEX "PolicyVersion_treasuryId_createdAt_idx" ON "PolicyVersion"("treasuryId", "createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "PolicyVersion_treasuryId_version_key" ON "PolicyVersion"("treasuryId", "version");

-- CreateIndex
CREATE UNIQUE INDEX "Payment_onchainRef_key" ON "Payment"("onchainRef");

-- CreateIndex
CREATE UNIQUE INDEX "Payment_idempotencyKey_key" ON "Payment"("idempotencyKey");

-- CreateIndex
CREATE UNIQUE INDEX "Payment_txHash_key" ON "Payment"("txHash");

-- CreateIndex
CREATE INDEX "Payment_treasuryId_status_idx" ON "Payment"("treasuryId", "status");

-- CreateIndex
CREATE INDEX "Payment_treasuryId_createdAt_idx" ON "Payment"("treasuryId", "createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "Activity_txHash_key" ON "Activity"("txHash");

-- CreateIndex
CREATE INDEX "Activity_treasuryId_occurredAt_idx" ON "Activity"("treasuryId", "occurredAt");

-- CreateIndex
CREATE UNIQUE INDEX "Receipt_paymentId_key" ON "Receipt"("paymentId");

-- CreateIndex
CREATE UNIQUE INDEX "Receipt_activityId_key" ON "Receipt"("activityId");

-- CreateIndex
CREATE UNIQUE INDEX "Receipt_txHash_key" ON "Receipt"("txHash");

-- CreateIndex
CREATE UNIQUE INDEX "Receipt_shareToken_key" ON "Receipt"("shareToken");

-- CreateIndex
CREATE INDEX "Receipt_treasuryId_createdAt_idx" ON "Receipt"("treasuryId", "createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "Agent_apiKeyHash_key" ON "Agent"("apiKeyHash");

-- CreateIndex
CREATE INDEX "Agent_treasuryId_status_idx" ON "Agent"("treasuryId", "status");

-- CreateIndex
CREATE UNIQUE INDEX "Agent_treasuryId_stellarAddress_key" ON "Agent"("treasuryId", "stellarAddress");

-- CreateIndex
CREATE INDEX "AllocationRuleSet_treasuryId_createdAt_idx" ON "AllocationRuleSet"("treasuryId", "createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "AllocationRuleSet_treasuryId_version_key" ON "AllocationRuleSet"("treasuryId", "version");

-- CreateIndex
CREATE UNIQUE INDEX "AllocationRun_onchainRef_key" ON "AllocationRun"("onchainRef");

-- CreateIndex
CREATE UNIQUE INDEX "AllocationRun_txHash_key" ON "AllocationRun"("txHash");

-- CreateIndex
CREATE INDEX "AllocationRun_treasuryId_createdAt_idx" ON "AllocationRun"("treasuryId", "createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "PreparedAction_hash_key" ON "PreparedAction"("hash");

-- CreateIndex
CREATE INDEX "PreparedAction_ownerAddress_status_idx" ON "PreparedAction"("ownerAddress", "status");

-- CreateIndex
CREATE INDEX "PreparedAction_status_expiresAt_idx" ON "PreparedAction"("status", "expiresAt");

-- CreateIndex
CREATE INDEX "PreparedAction_treasuryId_kind_idx" ON "PreparedAction"("treasuryId", "kind");
