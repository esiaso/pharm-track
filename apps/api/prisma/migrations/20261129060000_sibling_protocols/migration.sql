-- CliniTrack's and SupplyTrack's own protocols: line references, line cancellation,
-- the inbound message log and external drug codes.
-- AlterTable
ALTER TABLE "PrescriptionItem" ADD COLUMN "externalRef" TEXT,
ADD COLUMN "cancelledAt" TIMESTAMP(3),
ADD COLUMN "cancelReason" TEXT;

-- CreateIndex
CREATE INDEX "PrescriptionItem_externalRef_idx" ON "PrescriptionItem"("externalRef");

-- CreateTable
CREATE TABLE "InboundMessage" (
    "id" TEXT NOT NULL,
    "source" TEXT NOT NULL,
    "messageId" TEXT NOT NULL,
    "type" TEXT NOT NULL,
    "status" TEXT NOT NULL,
    "reason" TEXT,
    "payload" JSONB NOT NULL,
    "response" JSONB,
    "attempts" INTEGER NOT NULL DEFAULT 1,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "InboundMessage_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ExternalDrugCode" (
    "system" TEXT NOT NULL,
    "code" TEXT NOT NULL,
    "hptCode" TEXT NOT NULL,
    "updatedBy" TEXT NOT NULL,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ExternalDrugCode_pkey" PRIMARY KEY ("system","code")
);

-- CreateIndex
CREATE UNIQUE INDEX "InboundMessage_source_messageId_key" ON "InboundMessage"("source", "messageId");

-- CreateIndex
CREATE INDEX "InboundMessage_source_status_createdAt_idx" ON "InboundMessage"("source", "status", "createdAt");

-- CreateIndex
CREATE INDEX "ExternalDrugCode_hptCode_idx" ON "ExternalDrugCode"("hptCode");

-- AddForeignKey
ALTER TABLE "ExternalDrugCode" ADD CONSTRAINT "ExternalDrugCode_hptCode_fkey" FOREIGN KEY ("hptCode") REFERENCES "Drug"("hptCode") ON DELETE RESTRICT ON UPDATE CASCADE;
