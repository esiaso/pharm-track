-- CreateEnum
CREATE TYPE "AllergyGrading" AS ENUM ('CONFIRMED_SEVERE', 'ANY_MATCH');

-- AlterTable
ALTER TABLE "FacilityProfile" ADD COLUMN     "allergyGrading" "AllergyGrading" NOT NULL DEFAULT 'CONFIRMED_SEVERE';
