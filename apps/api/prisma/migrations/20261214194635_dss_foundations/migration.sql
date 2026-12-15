-- CreateEnum
CREATE TYPE "KnowledgeTier" AS ENUM ('STARTER', 'LICENSED', 'NATIONAL', 'FACILITY_MTC');

-- CreateEnum
CREATE TYPE "AllergyClassRelation" AS ENUM ('MEMBER', 'CROSS_REACTIVE');

-- CreateEnum
CREATE TYPE "KnowledgeReleaseStatus" AS ENUM ('PUBLISHED', 'WITHDRAWN');

-- AlterEnum
-- This migration adds more than one value to an enum.
-- With PostgreSQL versions 11 and earlier, this is not possible
-- in a single migration. This can be worked around by creating
-- multiple migrations, each migration adding only one value to
-- the enum.


ALTER TYPE "RuleKind" ADD VALUE 'ALLERGY_CROSS_REACTIVITY';
ALTER TYPE "RuleKind" ADD VALUE 'DUPLICATE_GROUP';

-- AlterTable
ALTER TABLE "RuleSet" ADD COLUMN     "tier" "KnowledgeTier" NOT NULL DEFAULT 'LICENSED';

-- AlterTable
ALTER TABLE "SafetyAlert" ADD COLUMN     "ruleRef" TEXT,
ADD COLUMN     "ruleSource" TEXT;

-- CreateTable
CREATE TABLE "AllergyClassRule" (
    "id" TEXT NOT NULL,
    "classCode" TEXT NOT NULL,
    "className" TEXT NOT NULL,
    "relation" "AllergyClassRelation" NOT NULL,
    "atcPrefix" TEXT NOT NULL,
    "crossName" TEXT,
    "note" TEXT,
    "terms" TEXT[],
    "status" "RuleStatus" NOT NULL DEFAULT 'ACTIVE',
    "ruleSetId" TEXT,
    "externalRef" TEXT,

    CONSTRAINT "AllergyClassRule_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "DuplicateGroupRule" (
    "id" TEXT NOT NULL,
    "groupName" TEXT NOT NULL,
    "atcPrefix" TEXT NOT NULL,
    "exempt" BOOLEAN NOT NULL DEFAULT false,
    "status" "RuleStatus" NOT NULL DEFAULT 'ACTIVE',
    "ruleSetId" TEXT,
    "externalRef" TEXT,

    CONSTRAINT "DuplicateGroupRule_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "KnowledgeRelease" (
    "id" TEXT NOT NULL,
    "version" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "createdBy" TEXT NOT NULL,
    "reason" TEXT NOT NULL,
    "ruleSetIds" TEXT[],
    "rowCounts" JSONB NOT NULL,
    "sha256" TEXT NOT NULL,
    "content" TEXT NOT NULL,
    "status" "KnowledgeReleaseStatus" NOT NULL DEFAULT 'PUBLISHED',
    "withdrawnBy" TEXT,
    "withdrawnAt" TIMESTAMP(3),

    CONSTRAINT "KnowledgeRelease_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "AllergyClassRule_classCode_idx" ON "AllergyClassRule"("classCode");

-- CreateIndex
CREATE INDEX "AllergyClassRule_ruleSetId_idx" ON "AllergyClassRule"("ruleSetId");

-- CreateIndex
CREATE INDEX "DuplicateGroupRule_ruleSetId_idx" ON "DuplicateGroupRule"("ruleSetId");

-- CreateIndex
CREATE UNIQUE INDEX "KnowledgeRelease_version_key" ON "KnowledgeRelease"("version");

-- CreateIndex
CREATE INDEX "KnowledgeRelease_status_createdAt_idx" ON "KnowledgeRelease"("status", "createdAt");

-- AddForeignKey
ALTER TABLE "AllergyClassRule" ADD CONSTRAINT "AllergyClassRule_ruleSetId_fkey" FOREIGN KEY ("ruleSetId") REFERENCES "RuleSet"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "DuplicateGroupRule" ADD CONSTRAINT "DuplicateGroupRule_ruleSetId_fkey" FOREIGN KEY ("ruleSetId") REFERENCES "RuleSet"("id") ON DELETE SET NULL ON UPDATE CASCADE;
