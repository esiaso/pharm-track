-- The formulary built from SupplyTrack's pharmaceutical items, coded from CliniTrack's medicines.
-- CreateEnum
CREATE TYPE "FormularyItemStatus" AS ENUM ('IN_FORMULARY', 'INCOMPLETE', 'UNMATCHED', 'LEFT_OUT');

-- CreateTable
CREATE TABLE "FormularyItem" (
    "internalCode" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "brandName" TEXT,
    "manufacturer" TEXT,
    "genericName" TEXT,
    "strength" TEXT,
    "dosageForm" TEXT,
    "route" TEXT,
    "unit" TEXT,
    "packSize" TEXT,
    "controlled" BOOLEAN NOT NULL DEFAULT false,
    "schedule" TEXT,
    "supplyHptCode" TEXT,
    "supplyAtcCode" TEXT,
    "active" BOOLEAN NOT NULL DEFAULT true,
    "listed" BOOLEAN NOT NULL DEFAULT true,
    "chosenCode" TEXT,
    "chosenBy" TEXT,
    "leftOut" BOOLEAN NOT NULL DEFAULT false,
    "clinitrackCode" TEXT,
    "matchedBy" TEXT,
    "hptCode" TEXT,
    "atcCode" TEXT,
    "status" "FormularyItemStatus" NOT NULL DEFAULT 'UNMATCHED',
    "note" TEXT,
    "drugId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "FormularyItem_pkey" PRIMARY KEY ("internalCode")
);

-- CreateTable
CREATE TABLE "ClinitrackMedicine" (
    "code" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "unit" TEXT,
    "strength" TEXT,
    "form" TEXT,
    "route" TEXT,
    "hptCode" TEXT,
    "atcCode" TEXT,
    "active" BOOLEAN NOT NULL,
    "supplyItemCode" TEXT,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ClinitrackMedicine_pkey" PRIMARY KEY ("code")
);

-- CreateTable
CREATE TABLE "FormularyPull" (
    "id" TEXT NOT NULL,
    "status" TEXT NOT NULL,
    "startedBy" TEXT NOT NULL,
    "startedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "finishedAt" TIMESTAMP(3),
    "counts" JSONB,
    "error" TEXT,

    CONSTRAINT "FormularyPull_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "FormularyItem_status_idx" ON "FormularyItem"("status");

-- CreateIndex
CREATE INDEX "FormularyItem_drugId_idx" ON "FormularyItem"("drugId");

-- CreateIndex
CREATE INDEX "FormularyPull_startedAt_idx" ON "FormularyPull"("startedAt");

-- AddForeignKey
ALTER TABLE "FormularyItem" ADD CONSTRAINT "FormularyItem_drugId_fkey" FOREIGN KEY ("drugId") REFERENCES "Drug"("id") ON DELETE SET NULL ON UPDATE CASCADE;

