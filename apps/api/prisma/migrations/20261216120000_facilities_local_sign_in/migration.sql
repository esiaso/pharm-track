-- PharmTrack password sign-in (AUTH_MODE=local): one facility and one pharmacy per person.
ALTER TABLE "StaffMember" ADD COLUMN "storeId" TEXT,
ADD COLUMN "passwordHash" TEXT,
ADD COLUMN "passwordChangedAt" TIMESTAMP(3);

-- Facilities, their HMIS connector and their pharmacies (Administration > Facilities).
CREATE TYPE "HmisConnector" AS ENUM ('CLINITRACK_SYNERGYONE', 'CLINITRACK_PHARMTRACK_V1', 'NONE');

CREATE TABLE "Facility" (
    "id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "mflCode" TEXT,
    "hmisConnector" "HmisConnector" NOT NULL DEFAULT 'NONE',
    "hmisFacilityCode" TEXT,
    "active" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "Facility_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "Facility_hmisFacilityCode_key" ON "Facility"("hmisFacilityCode");

CREATE TABLE "Pharmacy" (
    "id" TEXT NOT NULL,
    "facilityId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "isDefault" BOOLEAN NOT NULL DEFAULT false,
    "active" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "Pharmacy_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "Pharmacy_facilityId_idx" ON "Pharmacy"("facilityId");
ALTER TABLE "Pharmacy" ADD CONSTRAINT "Pharmacy_facilityId_fkey" FOREIGN KEY ("facilityId") REFERENCES "Facility"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
