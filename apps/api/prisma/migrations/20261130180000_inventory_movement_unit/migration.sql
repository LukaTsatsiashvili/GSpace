-- Preserve the unit recorded before any future metadata correction.
ALTER TABLE "InventoryMovement" ADD COLUMN "unit" TEXT;
UPDATE "InventoryMovement" AS m SET "unit" = s."unit" FROM "InventoryStock" AS s WHERE m."stockId" = s."id";
ALTER TABLE "InventoryMovement" ALTER COLUMN "unit" SET NOT NULL;
