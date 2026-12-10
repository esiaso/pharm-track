-- A recall SupplyTrack withdraws stops blocking its batch.
-- AlterTable
ALTER TABLE "BatchRecall" ADD COLUMN "withdrawnAt" TIMESTAMP(3),
ADD COLUMN "withdrawReason" TEXT;
