-- AlterTable
ALTER TABLE "PreparedAction" ADD COLUMN "activeKey" TEXT;
ALTER TABLE "PreparedAction" ADD COLUMN "paymentId" TEXT;

-- CreateTable
CREATE TABLE "RateLimitBucket" (
    "key" TEXT NOT NULL PRIMARY KEY,
    "windowStart" BIGINT NOT NULL,
    "count" INTEGER NOT NULL
);

-- RedefineTables
PRAGMA defer_foreign_keys=ON;
PRAGMA foreign_keys=OFF;
CREATE TABLE "new_Agent" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "treasuryId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "stellarAddress" TEXT NOT NULL,
    "apiKeyHash" TEXT NOT NULL,
    "status" TEXT NOT NULL,
    "perTxLimit" TEXT NOT NULL,
    "dailyLimit" TEXT NOT NULL,
    "canExecute" BOOLEAN NOT NULL DEFAULT false,
    "lastUsedAt" DATETIME,
    "activatedAt" DATETIME,
    "revokedAt" DATETIME,
    "txHash" TEXT,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "Agent_treasuryId_fkey" FOREIGN KEY ("treasuryId") REFERENCES "Treasury" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);
INSERT INTO "new_Agent" ("activatedAt", "apiKeyHash", "canExecute", "createdAt", "dailyLimit", "id", "lastUsedAt", "name", "perTxLimit", "revokedAt", "status", "stellarAddress", "treasuryId", "txHash") SELECT "activatedAt", "apiKeyHash", "canExecute", "createdAt", "dailyLimit", "id", "lastUsedAt", "name", "perTxLimit", "revokedAt", "status", "stellarAddress", "treasuryId", "txHash" FROM "Agent";
DROP TABLE "Agent";
ALTER TABLE "new_Agent" RENAME TO "Agent";
CREATE UNIQUE INDEX "Agent_apiKeyHash_key" ON "Agent"("apiKeyHash");
CREATE INDEX "Agent_treasuryId_status_idx" ON "Agent"("treasuryId", "status");
CREATE UNIQUE INDEX "Agent_treasuryId_stellarAddress_key" ON "Agent"("treasuryId", "stellarAddress");
CREATE TABLE "new_User" (
    "address" TEXT NOT NULL PRIMARY KEY,
    "sessionEpoch" INTEGER NOT NULL DEFAULT 0,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "lastSeenAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
);
INSERT INTO "new_User" ("address", "createdAt", "lastSeenAt") SELECT "address", "createdAt", "lastSeenAt" FROM "User";
DROP TABLE "User";
ALTER TABLE "new_User" RENAME TO "User";
PRAGMA foreign_keys=ON;
PRAGMA defer_foreign_keys=OFF;

-- CreateIndex
CREATE UNIQUE INDEX "PreparedAction_activeKey_key" ON "PreparedAction"("activeKey");

-- CreateIndex
CREATE INDEX "PreparedAction_paymentId_idx" ON "PreparedAction"("paymentId");
