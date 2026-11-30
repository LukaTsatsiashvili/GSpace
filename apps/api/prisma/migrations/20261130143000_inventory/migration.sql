CREATE TABLE "InventoryLocation" (
  "id" TEXT PRIMARY KEY, "name" TEXT NOT NULL, "notes" TEXT NOT NULL DEFAULT '',
  "branchId" TEXT NOT NULL REFERENCES "Branch"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  "departmentId" TEXT REFERENCES "Department"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX "InventoryLocation_branchId_departmentId_idx" ON "InventoryLocation"("branchId","departmentId");
CREATE UNIQUE INDEX "InventoryLocation_scope_name_key" ON "InventoryLocation"("branchId",COALESCE("departmentId",''),lower("name"));
CREATE TABLE "InventoryStock" (
  "id" TEXT PRIMARY KEY, "number" SERIAL NOT NULL UNIQUE,
  "locationId" TEXT NOT NULL REFERENCES "InventoryLocation"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  "name" TEXT NOT NULL, "category" TEXT NOT NULL, "unit" TEXT NOT NULL,
  "onHand" INTEGER NOT NULL DEFAULT 0 CHECK ("onHand" BETWEEN 0 AND 1000000000),
  "minimum" INTEGER NOT NULL DEFAULT 0 CHECK ("minimum" BETWEEN 0 AND 1000000000),
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP, "updatedAt" TIMESTAMP(3) NOT NULL,
  UNIQUE ("locationId","name","unit")
);
CREATE INDEX "InventoryStock_locationId_category_idx" ON "InventoryStock"("locationId","category");
CREATE UNIQUE INDEX "InventoryStock_normalized_name_key" ON "InventoryStock"("locationId",lower("name"),lower("unit"));
CREATE TABLE "InventoryMovement" (
  "id" TEXT PRIMARY KEY, "stockId" TEXT NOT NULL REFERENCES "InventoryStock"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  "action" TEXT NOT NULL CHECK ("action" IN ('RECEIVE','ISSUE','CORRECT')),
  "quantity" INTEGER NOT NULL CHECK ("quantity" <> 0),
  "before" INTEGER NOT NULL CHECK ("before" BETWEEN 0 AND 1000000000),
  "after" INTEGER NOT NULL CHECK ("after" BETWEEN 0 AND 1000000000),
  "actorId" TEXT NOT NULL, "actorName" TEXT NOT NULL, "recipientId" TEXT, "recipientName" TEXT,
  "reason" TEXT NOT NULL, "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CHECK ("after" = "before" + "quantity"),
  CHECK (("action" = 'ISSUE' AND "quantity" < 0 AND "recipientId" IS NOT NULL AND "recipientName" IS NOT NULL)
      OR ("action" = 'RECEIVE' AND "quantity" > 0 AND "recipientId" IS NULL AND "recipientName" IS NULL)
      OR ("action" = 'CORRECT' AND "recipientId" IS NULL AND "recipientName" IS NULL))
);
CREATE INDEX "InventoryMovement_stockId_createdAt_idx" ON "InventoryMovement"("stockId","createdAt");
CREATE INDEX "InventoryMovement_createdAt_idx" ON "InventoryMovement"("createdAt");
