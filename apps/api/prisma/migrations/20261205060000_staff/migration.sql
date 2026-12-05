-- Staff list: PharmTrack roles and facilities for people signing in through SynergyOne ID.
CREATE TABLE "StaffMember" (
    "id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "username" TEXT,
    "employeeNumber" TEXT,
    "ssoSubject" TEXT,
    "roles" TEXT[],
    "facilityIds" TEXT[],
    "active" BOOLEAN NOT NULL DEFAULT true,
    "lastSignInAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "StaffMember_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "StaffMember_username_key" ON "StaffMember"("username");
CREATE UNIQUE INDEX "StaffMember_employeeNumber_key" ON "StaffMember"("employeeNumber");
CREATE UNIQUE INDEX "StaffMember_ssoSubject_key" ON "StaffMember"("ssoSubject");
