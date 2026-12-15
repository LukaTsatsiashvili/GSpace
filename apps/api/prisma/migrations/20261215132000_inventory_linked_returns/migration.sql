-- Existing issues and other movement rows remain immutable.
ALTER TABLE "InventoryMovement" ADD COLUMN "originalIssueId" TEXT;
ALTER TABLE "InventoryMovement" ADD CONSTRAINT "InventoryMovement_originalIssueId_fkey" FOREIGN KEY ("originalIssueId") REFERENCES "InventoryMovement"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
CREATE INDEX "InventoryMovement_originalIssueId_idx" ON "InventoryMovement"("originalIssueId");

-- Replace only the previous action/participant checks, preserving balance checks.
DO $$
DECLARE constraint_name text;
BEGIN
  FOR constraint_name IN SELECT conname FROM pg_constraint
    WHERE conrelid = '"InventoryMovement"'::regclass AND contype='c'
    AND pg_get_constraintdef(oid) LIKE '%action%'
  LOOP
    EXECUTE format('ALTER TABLE "InventoryMovement" DROP CONSTRAINT %I', constraint_name);
  END LOOP;
END $$;
ALTER TABLE "InventoryMovement" ADD CONSTRAINT "InventoryMovement_action_check"
CHECK ("action" IN ('RECEIVE','ISSUE','CORRECT','RETURN'));
ALTER TABLE "InventoryMovement" ADD CONSTRAINT "InventoryMovement_action_participant_check"
CHECK (
 ("action"='ISSUE' AND "quantity"<0 AND "recipientId" IS NOT NULL AND "recipientName" IS NOT NULL AND "originalIssueId" IS NULL)
 OR ("action"='RECEIVE' AND "quantity">0 AND "recipientId" IS NULL AND "recipientName" IS NULL AND "originalIssueId" IS NULL)
 OR ("action"='CORRECT' AND "recipientId" IS NULL AND "recipientName" IS NULL AND "originalIssueId" IS NULL)
 OR ("action"='RETURN' AND "quantity">0 AND "recipientId" IS NOT NULL AND "recipientName" IS NOT NULL AND "originalIssueId" IS NOT NULL AND "originalIssueId"<>"id")
);
