CREATE TABLE "DigitalLicense" (
 "id" TEXT PRIMARY KEY, "number" SERIAL NOT NULL UNIQUE,
 "name" TEXT NOT NULL, "vendor" TEXT NOT NULL, "edition" TEXT NOT NULL DEFAULT '',
 "model" TEXT NOT NULL CHECK ("model" IN ('Individual','Multi-user','Device-bound')),
 "total" INTEGER NOT NULL CHECK ("total" BETWEEN 1 AND 100000),
 "amount" DECIMAL(18,2) NOT NULL CHECK ("amount" >= 0),
 "currency" TEXT NOT NULL CHECK ("currency" IN ('GEL','USD','EUR')),
 "billing" TEXT NOT NULL CHECK ("billing" IN ('Monthly','Quarterly','Yearly','Custom','One-time')),
 "start" TIMESTAMP(3) NOT NULL, "renewal" TIMESTAMP(3),
 "autoRenew" BOOLEAN NOT NULL DEFAULT false,
 "branchId" TEXT NOT NULL REFERENCES "Branch"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
 "departmentId" TEXT REFERENCES "Department"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
 "ownerId" TEXT NOT NULL REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
 "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP, "updatedAt" TIMESTAMP(3) NOT NULL,
 CHECK ("model" <> 'Individual' OR "total" = 1),
 CHECK ("renewal" IS NULL OR "renewal" >= "start"),
 CHECK (("billing" = 'One-time' AND NOT "autoRenew") OR ("billing" <> 'One-time' AND "renewal" IS NOT NULL))
);
CREATE INDEX "DigitalLicense_branchId_departmentId_idx" ON "DigitalLicense"("branchId","departmentId");
CREATE TABLE "LicenseSeat" (
 "id" TEXT PRIMARY KEY,
 "licenseId" TEXT NOT NULL REFERENCES "DigitalLicense"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
 "targetId" TEXT NOT NULL, "targetName" TEXT NOT NULL,
 "assignedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP, "releasedAt" TIMESTAMP(3)
);
CREATE INDEX "LicenseSeat_licenseId_releasedAt_idx" ON "LicenseSeat"("licenseId","releasedAt");
CREATE UNIQUE INDEX "LicenseSeat_active_target_key" ON "LicenseSeat"("licenseId","targetId") WHERE "releasedAt" IS NULL;
