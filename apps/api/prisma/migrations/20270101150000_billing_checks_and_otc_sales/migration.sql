-- CreateEnum
CREATE TYPE "PrescriptionChannel" AS ENUM ('PRESCRIBED', 'OTC');

-- CreateEnum
CREATE TYPE "BillingOutcome" AS ENUM ('CLEAR', 'NOT_CLEAR', 'UNKNOWN');

-- CreateEnum
CREATE TYPE "BillingRule" AS ENUM ('REQUIRE_REASON', 'BLOCK', 'SHOW');

-- AlterTable
ALTER TABLE "Drug" ADD COLUMN     "overTheCounter" BOOLEAN NOT NULL DEFAULT false;

-- AlterTable
ALTER TABLE "FacilityProfile" ADD COLUMN     "billingRule" "BillingRule" NOT NULL DEFAULT 'REQUIRE_REASON';

-- AlterTable
ALTER TABLE "Prescription" ADD COLUMN     "cashierTicket" TEXT,
ADD COLUMN     "channel" "PrescriptionChannel" NOT NULL DEFAULT 'PRESCRIBED',
ADD COLUMN     "orderNumber" TEXT,
ADD COLUMN     "saleId" TEXT;

-- CreateTable
CREATE TABLE "BillingCheck" (
    "id" TEXT NOT NULL,
    "dispenseOrderId" TEXT NOT NULL,
    "outcome" "BillingOutcome" NOT NULL,
    "items" JSONB NOT NULL,
    "reason" TEXT,
    "checkedBy" TEXT NOT NULL,
    "checkedByName" TEXT,
    "checkedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "BillingCheck_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "BillingCheck_dispenseOrderId_idx" ON "BillingCheck"("dispenseOrderId");

-- CreateIndex
CREATE INDEX "BillingCheck_checkedAt_idx" ON "BillingCheck"("checkedAt");

-- CreateIndex
CREATE UNIQUE INDEX "Prescription_saleId_key" ON "Prescription"("saleId");

-- AddForeignKey
ALTER TABLE "BillingCheck" ADD CONSTRAINT "BillingCheck_dispenseOrderId_fkey" FOREIGN KEY ("dispenseOrderId") REFERENCES "DispenseOrder"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

