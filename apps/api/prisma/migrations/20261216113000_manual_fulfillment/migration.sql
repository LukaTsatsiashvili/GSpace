-- Explicit note-only manual execution; existing workflow versions remain unchanged.
ALTER TABLE "ApprovalTypeVersion" ADD COLUMN "manualTargetKind" TEXT, ADD COLUMN "manualTargetId" TEXT;
ALTER TABLE "ApprovalTypeVersion" ADD CONSTRAINT "ApprovalTypeVersion_manual_target_check"
CHECK (("manualTargetKind" IS NULL AND "manualTargetId" IS NULL) OR
 ("fulfillmentType"='MANUAL_FULFILLMENT' AND "manualTargetKind" IS NOT NULL AND "manualTargetKind" IN ('USER','ROLE') AND "manualTargetId" IS NOT NULL));
ALTER TABLE "ApprovalRequest" ADD COLUMN "manualBeneficiaryDepartmentId" TEXT;
CREATE TABLE "ApprovalManualCompletion" (
 "requestId" TEXT PRIMARY KEY,
 "actorId" TEXT NOT NULL,
 "actorName" TEXT NOT NULL,
 "note" TEXT NOT NULL CHECK (length(btrim("note")) BETWEEN 1 AND 2000),
 "completedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
 CONSTRAINT "ApprovalManualCompletion_requestId_fkey" FOREIGN KEY ("requestId") REFERENCES "ApprovalRequest"("id") ON DELETE RESTRICT ON UPDATE CASCADE
);
INSERT INTO "Permission" ("id","key","description") VALUES ('e7e7f261-1617-48da-a5bd-48e70279ad17','approvals.fulfill','Record explicitly authorized request fulfillment') ON CONFLICT ("key") DO NOTHING;
INSERT INTO "RolePermission" ("roleId","permissionId") SELECT r."id",p."id" FROM "Role" r CROSS JOIN "Permission" p WHERE r."key"='SYSTEM_ADMIN' AND p."key"='approvals.fulfill' ON CONFLICT DO NOTHING;
