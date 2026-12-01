BEGIN;
CREATE TABLE "MaintenanceSchedule" (
 "id" TEXT PRIMARY KEY, "resourceId" TEXT NOT NULL REFERENCES "Resource"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
 "task" TEXT NOT NULL, "frequency" TEXT NOT NULL, "customDays" INTEGER, "nextDue" TIMESTAMP(3) NOT NULL,
 "ownerId" TEXT NOT NULL, "ownerName" TEXT NOT NULL, "active" BOOLEAN NOT NULL DEFAULT true,
 "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP, "updatedAt" TIMESTAMP(3) NOT NULL
);
CREATE INDEX "MaintenanceSchedule_resourceId_active_idx" ON "MaintenanceSchedule"("resourceId","active");
CREATE TABLE "MaintenanceIncident" (
 "id" TEXT PRIMARY KEY, "number" SERIAL NOT NULL UNIQUE,
 "resourceId" TEXT NOT NULL REFERENCES "Resource"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
 "issue" TEXT NOT NULL, "priority" TEXT NOT NULL, "description" TEXT NOT NULL, "status" TEXT NOT NULL DEFAULT 'Open',
 "originBranchId" TEXT NOT NULL, "originDepartmentId" TEXT, "originBranchName" TEXT NOT NULL, "originDepartmentName" TEXT,
 "previousStatus" "ResourceStatus" NOT NULL, "custodyItemId" TEXT, "reporterId" TEXT NOT NULL, "reporterName" TEXT NOT NULL,
 "assigneeId" TEXT, "assigneeName" TEXT, "channel" TEXT, "provider" TEXT,
 "estimatedCost" DECIMAL(18,2), "estimatedCurrency" TEXT, "actualCost" DECIMAL(18,2), "currency" TEXT,
 "resolution" TEXT, "condition" TEXT, "resolvedById" TEXT, "resolvedAt" TIMESTAMP(3), "closedAt" TIMESTAMP(3),
 "scheduleId" TEXT REFERENCES "MaintenanceSchedule"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
 "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP, "updatedAt" TIMESTAMP(3) NOT NULL
);
CREATE INDEX "MaintenanceIncident_resourceId_status_idx" ON "MaintenanceIncident"("resourceId","status");
CREATE INDEX "MaintenanceIncident_originBranchId_originDepartmentId_idx" ON "MaintenanceIncident"("originBranchId","originDepartmentId");
CREATE INDEX "MaintenanceIncident_assigneeId_status_idx" ON "MaintenanceIncident"("assigneeId","status");
CREATE UNIQUE INDEX "maintenance_one_active_per_asset" ON "MaintenanceIncident"("resourceId") WHERE "status" IN ('Open','In progress','Resolved');
CREATE TABLE "MaintenanceEvent" (
 "id" TEXT PRIMARY KEY, "incidentId" TEXT NOT NULL REFERENCES "MaintenanceIncident"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
 "actorId" TEXT NOT NULL, "actorName" TEXT NOT NULL, "action" TEXT NOT NULL, "note" TEXT NOT NULL DEFAULT '',
 "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX "MaintenanceEvent_incidentId_createdAt_idx" ON "MaintenanceEvent"("incidentId","createdAt");
CREATE TABLE "MaintenanceEvidence" (
 "id" TEXT PRIMARY KEY, "incidentId" TEXT NOT NULL REFERENCES "MaintenanceIncident"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
 "filename" TEXT NOT NULL, "mimeType" TEXT NOT NULL, "byteSize" INTEGER NOT NULL, "content" BYTEA NOT NULL,
 "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX "MaintenanceEvidence_incidentId_idx" ON "MaintenanceEvidence"("incidentId");
-- Backstop against competing lifecycle changes from other routes.
CREATE FUNCTION gspace_maintenance_resource_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE phase TEXT;
BEGIN
 SELECT "status" INTO phase FROM "MaintenanceIncident" WHERE "resourceId"=OLD."id" AND "status" IN ('Open','In progress','Resolved');
 IF phase IS NOT NULL AND (NEW."branchId" IS DISTINCT FROM OLD."branchId" OR NEW."departmentId" IS DISTINCT FROM OLD."departmentId" OR NEW."condition" IS DISTINCT FROM OLD."condition" OR NEW."resourceType" IS DISTINCT FROM OLD."resourceType" OR NEW."location" IS DISTINCT FROM OLD."location" OR NEW."status" IS DISTINCT FROM OLD."status") THEN
  IF NOT (phase='In progress' AND OLD."status" IN ('AVAILABLE','ASSIGNED') AND NEW."status"='IN_MAINTENANCE' AND NEW."branchId"=OLD."branchId" AND NEW."departmentId" IS NOT DISTINCT FROM OLD."departmentId" AND NEW."condition"=OLD."condition" AND NEW."resourceType"=OLD."resourceType" AND NEW."location"=OLD."location") THEN
   RAISE EXCEPTION 'Active maintenance incident prevents resource change' USING ERRCODE='23514';
  END IF;
 END IF;
 RETURN NEW;
END; $$;
CREATE TRIGGER maintenance_resource_guard BEFORE UPDATE ON "Resource" FOR EACH ROW EXECUTE FUNCTION gspace_maintenance_resource_guard();
CREATE FUNCTION gspace_maintenance_custody_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE rid TEXT;
BEGIN
 rid := CASE WHEN TG_OP='DELETE' THEN OLD."resourceId" ELSE NEW."resourceId" END;
 PERFORM 1 FROM "Resource" WHERE "id"=rid FOR UPDATE;
 IF EXISTS(SELECT 1 FROM "MaintenanceIncident" WHERE "resourceId"=rid AND "status" IN ('Open','In progress','Resolved')) THEN
  RAISE EXCEPTION 'Active maintenance incident prevents custody change' USING ERRCODE='23514';
 END IF;
 IF TG_OP='DELETE' THEN RETURN OLD; END IF;
 RETURN NEW;
END; $$;
CREATE TRIGGER maintenance_custody_guard BEFORE INSERT OR UPDATE OR DELETE ON "AssignmentItem" FOR EACH ROW EXECUTE FUNCTION gspace_maintenance_custody_guard();

-- Preserve physical custody and organizational scope while an incident is active.
CREATE FUNCTION gspace_maintenance_user_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF (NEW."active" IS DISTINCT FROM OLD."active" OR NEW."branchId" IS DISTINCT FROM OLD."branchId" OR NEW."departmentId" IS DISTINCT FROM OLD."departmentId")
 AND EXISTS(SELECT 1 FROM "MaintenanceIncident" i JOIN "AssignmentItem" ai ON ai."id"=i."custodyItemId" JOIN "Assignment" a ON a."id"=ai."assignmentId" WHERE a."recipientId"=OLD."id" AND i."status" IN ('Open','In progress','Resolved')) THEN
  RAISE EXCEPTION 'Active maintenance incident prevents custodian relocation or deactivation' USING ERRCODE='23514';
 END IF;
 RETURN NEW;
END; $$;
CREATE TRIGGER maintenance_user_guard BEFORE UPDATE ON "User" FOR EACH ROW EXECUTE FUNCTION gspace_maintenance_user_guard();
CREATE FUNCTION gspace_maintenance_department_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF (NEW."active" IS DISTINCT FROM OLD."active" OR NEW."branchId" IS DISTINCT FROM OLD."branchId") AND EXISTS(SELECT 1 FROM "MaintenanceIncident" i WHERE i."originDepartmentId"=OLD."id" AND i."status" IN ('Open','In progress','Resolved')) THEN
  RAISE EXCEPTION 'Active maintenance incident prevents department relocation or deactivation' USING ERRCODE='23514';
 END IF;
 RETURN NEW;
END; $$;
CREATE TRIGGER maintenance_department_guard BEFORE UPDATE ON "Department" FOR EACH ROW EXECUTE FUNCTION gspace_maintenance_department_guard();
CREATE FUNCTION gspace_maintenance_branch_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF (NEW."active" IS DISTINCT FROM OLD."active" OR NEW."kind" IS DISTINCT FROM OLD."kind") AND EXISTS(SELECT 1 FROM "MaintenanceIncident" i WHERE i."originBranchId"=OLD."id" AND i."status" IN ('Open','In progress','Resolved')) THEN
  RAISE EXCEPTION 'Active maintenance incident prevents branch reclassification or deactivation' USING ERRCODE='23514';
 END IF;
 RETURN NEW;
END; $$;
CREATE TRIGGER maintenance_branch_guard BEFORE UPDATE ON "Branch" FOR EACH ROW EXECUTE FUNCTION gspace_maintenance_branch_guard();
COMMIT;
