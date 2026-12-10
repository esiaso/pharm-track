-- AlterTable
ALTER TABLE "Prescription" ADD COLUMN     "queueTokenId" INTEGER,
ADD COLUMN     "queueTokenNumber" TEXT;

-- CreateTable
CREATE TABLE "MareziQueueSettings" (
    "facilityId" TEXT NOT NULL,
    "enabled" BOOLEAN NOT NULL DEFAULT false,
    "clinitrackCode" TEXT NOT NULL,
    "counters" JSONB NOT NULL DEFAULT '[]',
    "sendOnPoints" JSONB NOT NULL DEFAULT '[]',
    "pollSeconds" INTEGER NOT NULL DEFAULT 8,
    "updatedBy" TEXT NOT NULL,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "MareziQueueSettings_pkey" PRIMARY KEY ("facilityId")
);

-- CreateTable
CREATE TABLE "MareziQueueSeat" (
    "facilityId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "counterId" INTEGER NOT NULL,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "MareziQueueSeat_pkey" PRIMARY KEY ("facilityId","userId")
);

-- CreateTable
CREATE TABLE "MareziQueueServing" (
    "facilityId" TEXT NOT NULL,
    "counterId" INTEGER NOT NULL,
    "tokenId" INTEGER NOT NULL,
    "tokenNumber" TEXT,
    "fileNumber" TEXT,
    "ticket" TEXT,
    "encounterId" TEXT,
    "orderItemIds" TEXT[],
    "calledBy" TEXT NOT NULL,
    "calledAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "MareziQueueServing_pkey" PRIMARY KEY ("facilityId","counterId")
);

-- CreateIndex
CREATE INDEX "MareziQueueServing_facilityId_tokenId_idx" ON "MareziQueueServing"("facilityId", "tokenId");

-- CreateIndex
CREATE INDEX "Prescription_queueTokenId_idx" ON "Prescription"("queueTokenId");

