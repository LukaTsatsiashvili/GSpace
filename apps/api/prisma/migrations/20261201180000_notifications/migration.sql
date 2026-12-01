-- Additive notification storage; no historical business events are replayed.
CREATE TABLE "Notification" (
 "id" TEXT NOT NULL PRIMARY KEY,
 "recipientId" TEXT NOT NULL REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE,
 "module" TEXT NOT NULL, "entityType" TEXT NOT NULL, "entityId" TEXT NOT NULL,
 "title" TEXT NOT NULL, "message" TEXT NOT NULL, "priority" TEXT NOT NULL,
 "activeKey" TEXT, "eventKey" TEXT, "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
 "readAt" TIMESTAMP(3), "resolvedAt" TIMESTAMP(3),
 CONSTRAINT "Notification_priority_check" CHECK ("priority" IN ('Info','Success','Warning','Critical'))
);
CREATE UNIQUE INDEX "Notification_recipientId_entityType_entityId_activeKey_key" ON "Notification"("recipientId","entityType","entityId","activeKey");
CREATE UNIQUE INDEX "Notification_recipientId_eventKey_key" ON "Notification"("recipientId","eventKey");
CREATE INDEX "Notification_recipientId_createdAt_id_idx" ON "Notification"("recipientId","createdAt","id");
CREATE INDEX "Notification_recipientId_readAt_idx" ON "Notification"("recipientId","readAt");
CREATE INDEX "Notification_entityType_entityId_idx" ON "Notification"("entityType","entityId");

-- Current effective notification access, not a grant of additional module rights.
CREATE VIEW "NotificationUser" AS
SELECT u."id",u."branchId",r."key" AS "roleKey",
 ARRAY(SELECT d."id" FROM "Department" d WHERE d."leadUserId"=u."id" AND d."active" AND d."branchId"=u."branchId" AND (b."kind"='OFFICE' OR (b."kind"='LEGACY' AND b."code"='HEAD_OFFICE'))) AS "leadIds",
 ARRAY(SELECT p."key" FROM "RolePermission" rp JOIN "Permission" p ON p."id"=rp."permissionId" WHERE rp."roleId"=r."id" AND (r."key"<>'DEPARTMENT_LEAD' OR p."key" IN ('assets.view','assignments.manage','transfers.manage','inventory.manage','maintenance.manage','approvals.request'))) AS "permissions"
FROM "User" u JOIN "Role" r ON r."id"=u."roleId" JOIN "Branch" b ON b."id"=u."branchId"
WHERE u."active" AND r."active" AND b."active" AND r."key"<>'EMPLOYEE'
 AND (b."kind"<>'STORE' OR r."key"='BRANCH_MANAGER')
 AND (r."key"<>'DEPARTMENT_LEAD' OR ((b."kind"='OFFICE' OR (b."kind"='LEGACY' AND b."code"='HEAD_OFFICE')) AND EXISTS(SELECT 1 FROM "Department" d WHERE d."leadUserId"=u."id" AND d."active" AND d."branchId"=u."branchId")));

CREATE FUNCTION gspace_notify_scope(role_key text,user_branch text,leads text[],entity_branch text,entity_department text) RETURNS boolean LANGUAGE sql IMMUTABLE AS $$
 SELECT COALESCE(role_key IN ('SYSTEM_ADMIN','COMPANY_ADMIN') OR (user_branch=entity_branch AND (role_key<>'DEPARTMENT_LEAD' OR entity_department=ANY(leads))),false)
$$;
CREATE FUNCTION gspace_notify_resource(role_key text,user_branch text,leads text[],resource_id text,entity_branch text,entity_department text,resource_status text) RETURNS boolean LANGUAGE sql STABLE AS $$
 SELECT gspace_notify_scope(role_key,user_branch,leads,entity_branch,entity_department) AND
 (role_key<>'DEPARTMENT_LEAD' OR resource_status NOT IN ('ASSIGNED','IN_MAINTENANCE') OR
  (resource_status='IN_MAINTENANCE' AND NOT EXISTS(SELECT 1 FROM "AssignmentItem" i WHERE i."resourceId"=resource_id AND i."status" IN ('PENDING','ACCEPTED','ISSUE_REPORTED','RETURN_REQUESTED','TRANSFER_PENDING'))) OR
  EXISTS(SELECT 1 FROM "AssignmentItem" i JOIN "Assignment" x ON x."id"=i."assignmentId" JOIN "User" m ON m."id"=x."recipientId" WHERE i."resourceId"=resource_id AND m."branchId"=user_branch AND m."departmentId"=ANY(leads) AND i."status" IN ('PENDING','ACCEPTED','ISSUE_REPORTED','RETURN_REQUESTED','TRANSFER_PENDING') AND NOT(i."sourceItemId" IS NOT NULL AND i."status" IN ('PENDING','ISSUE_REPORTED'))))
$$;
CREATE VIEW "NotificationAccess" AS
SELECT u."id" AS "recipientId", 'resource'::text AS "entityType", 'resources'::text AS "module", e."id" AS "entityId" FROM "NotificationUser" u CROSS JOIN "Resource" e WHERE 'assets.view'=ANY(u."permissions") AND gspace_notify_resource(u."roleKey",u."branchId",u."leadIds",e."id",e."branchId",e."departmentId",e."status"::text)
UNION ALL
SELECT u."id" AS "recipientId", 'assignment'::text AS "entityType", 'assignments'::text AS "module", e."id" AS "entityId" FROM "NotificationUser" u CROSS JOIN "Assignment" e JOIN "User" recipient ON recipient."id"=e."recipientId" WHERE 'assignments.manage'=ANY(u."permissions") AND (u."roleKey" IN ('SYSTEM_ADMIN','COMPANY_ADMIN') OR (e."branchId"=u."branchId" AND (u."roleKey"<>'DEPARTMENT_LEAD' OR (recipient."branchId"=u."branchId" AND recipient."departmentId"=ANY(u."leadIds") AND NOT EXISTS(SELECT 1 FROM "AssignmentItem" ai JOIN "Resource" r ON r."id"=ai."resourceId" WHERE ai."assignmentId"=e."id" AND NOT gspace_notify_resource(u."roleKey",u."branchId",u."leadIds",r."id",r."branchId",r."departmentId",r."status"::text))))))
UNION ALL
SELECT u."id" AS "recipientId", 'approval'::text AS "entityType", 'approvals'::text AS "module", e."id" AS "entityId" FROM "NotificationUser" u CROSS JOIN "ApprovalRequest" e WHERE u."permissions" && ARRAY['approvals.request','approvals.review','approvals.configure','audit.view']::text[] AND (e."requesterId"=u."id" OR EXISTS(SELECT 1 FROM "ApprovalReview" ar WHERE ar."requestId"=e."id" AND ar."reviewerId"=u."id") OR ((u."roleKey" IN ('SYSTEM_ADMIN','COMPANY_ADMIN') AND 'approvals.configure'=ANY(u."permissions")) OR ('audit.view'=ANY(u."permissions") AND (u."roleKey" IN ('SYSTEM_ADMIN','COMPANY_ADMIN') OR e."branchId"=u."branchId"))))
UNION ALL
SELECT u."id" AS "recipientId", 'transfer'::text AS "entityType", 'transfers'::text AS "module", e."id" AS "entityId" FROM "NotificationUser" u CROSS JOIN "BranchTransfer" e WHERE 'transfers.manage'=ANY(u."permissions") AND (u."roleKey"='ASSET_MANAGER' OR gspace_notify_scope(u."roleKey",u."branchId",u."leadIds",e."sourceId",e."sourceDepartmentId") OR gspace_notify_scope(u."roleKey",u."branchId",u."leadIds",e."destinationId",e."destinationDepartmentId"))
UNION ALL
SELECT u."id" AS "recipientId", 'stock'::text AS "entityType", 'inventory'::text AS "module", e."id" AS "entityId" FROM "NotificationUser" u CROSS JOIN "InventoryStock" e JOIN "InventoryLocation" l ON l."id"=e."locationId" WHERE 'inventory.manage'=ANY(u."permissions") AND gspace_notify_scope(u."roleKey",u."branchId",u."leadIds",l."branchId",l."departmentId")
UNION ALL
SELECT u."id" AS "recipientId", 'license'::text AS "entityType", 'licenses'::text AS "module", e."id" AS "entityId" FROM "NotificationUser" u CROSS JOIN "DigitalLicense" e WHERE 'licenses.manage'=ANY(u."permissions") AND gspace_notify_scope(u."roleKey",u."branchId",u."leadIds",e."branchId",e."departmentId")
UNION ALL
SELECT u."id" AS "recipientId", 'incident'::text AS "entityType", 'maintenance'::text AS "module", e."id" AS "entityId" FROM "NotificationUser" u CROSS JOIN "MaintenanceIncident" e JOIN "Resource" r ON r."id"=e."resourceId" WHERE 'maintenance.manage'=ANY(u."permissions") AND gspace_notify_scope(u."roleKey",u."branchId",u."leadIds",e."originBranchId",e."originDepartmentId") AND gspace_notify_resource(u."roleKey",u."branchId",u."leadIds",r."id",r."branchId",r."departmentId",r."status"::text)
UNION ALL
SELECT u."id" AS "recipientId", 'schedule'::text AS "entityType", 'maintenance'::text AS "module", e."id" AS "entityId" FROM "NotificationUser" u CROSS JOIN "MaintenanceSchedule" e JOIN "Resource" r ON r."id"=e."resourceId" WHERE 'maintenance.manage'=ANY(u."permissions") AND gspace_notify_resource(u."roleKey",u."branchId",u."leadIds",r."id",r."branchId",r."departmentId",r."status"::text)
UNION ALL
SELECT u."id" AS "recipientId", 'diagnostic'::text AS "entityType", 'audit'::text AS "module", e."id" AS "entityId" FROM "NotificationUser" u CROSS JOIN "DiagnosticEvent" e WHERE u."roleKey"='SYSTEM_ADMIN' AND 'security.view'=ANY(u."permissions")
UNION ALL
SELECT u."id" AS "recipientId", 'security'::text AS "entityType", 'audit'::text AS "module", e."id" AS "entityId" FROM "NotificationUser" u CROSS JOIN "SecurityAuditEvent" e WHERE u."roleKey"='SYSTEM_ADMIN' AND 'security.view'=ANY(u."permissions");

-- Candidates are live actionable conditions. Local/explicit responsible users
-- are preferred; a System Administrator is the fallback only if none qualify.
CREATE VIEW "NotificationCandidate" AS
SELECT "recipientId","module","entityType","entityId","activeKey","title","message","priority"
FROM (SELECT c.*,bool_or(COALESCE(preferred,false)) OVER(PARTITION BY "entityType","entityId","activeKey") AS has_preferred
 FROM (SELECT a."recipientId",a."module",a."entityType",a."entityId",('review:'||e."currentStep")::text AS "activeKey",('Approval required')::text AS "title",(e."code"||' requires your review.')::text AS "message",('Info')::text AS "priority",(true) AS preferred,(false) AS fallback FROM "NotificationAccess" a JOIN "NotificationUser" u ON u."id"=a."recipientId" JOIN "ApprovalRequest" e ON e."id"=a."entityId" WHERE a."entityType"='approval' AND (e."status"='PENDING' AND EXISTS(SELECT 1 FROM "ApprovalReview" v WHERE v."requestId"=e."id" AND v."step"=e."currentStep" AND v."status"='PENDING' AND v."reviewerId"=u."id") AND u."roleKey" NOT IN ('BRANCH_MANAGER','DEPARTMENT_LEAD') AND 'approvals.review'=ANY(u."permissions"))
UNION ALL
SELECT a."recipientId",a."module",a."entityType",a."entityId",('changes')::text AS "activeKey",('Changes requested')::text AS "title",(e."code"||' needs changes before resubmission.')::text AS "message",('Warning')::text AS "priority",(true) AS preferred,(false) AS fallback FROM "NotificationAccess" a JOIN "NotificationUser" u ON u."id"=a."recipientId" JOIN "ApprovalRequest" e ON e."id"=a."entityId" WHERE a."entityType"='approval' AND (e."status"='CHANGES_REQUESTED' AND e."requesterId"=u."id" AND 'approvals.request'=ANY(u."permissions"))
UNION ALL
SELECT a."recipientId",a."module",a."entityType",a."entityId",('overdue:'||e."dueAt"::text||':'||e."currentStep")::text AS "activeKey",('Approval overdue')::text AS "title",(e."code"||' is past its review deadline.')::text AS "message",('Warning')::text AS "priority",(true) AS preferred,(false) AS fallback FROM "NotificationAccess" a JOIN "NotificationUser" u ON u."id"=a."recipientId" JOIN "ApprovalRequest" e ON e."id"=a."entityId" WHERE a."entityType"='approval' AND (e."status"='PENDING' AND e."dueAt"<CURRENT_TIMESTAMP AND ((e."requesterId"=u."id" AND 'approvals.request'=ANY(u."permissions")) OR ('approvals.review'=ANY(u."permissions") AND u."roleKey" NOT IN ('BRANCH_MANAGER','DEPARTMENT_LEAD') AND EXISTS(SELECT 1 FROM "ApprovalReview" v WHERE v."requestId"=e."id" AND v."step"=e."currentStep" AND v."status"='PENDING' AND v."reviewerId"=u."id"))))
UNION ALL
SELECT a."recipientId",a."module",a."entityType",a."entityId",('receipt')::text AS "activeKey",('Assignment confirmation required')::text AS "title",(e."code"||' awaits receipt confirmation.')::text AS "message",('Info')::text AS "priority",((u."id"=e."issuedById" OR (u."roleKey" IN ('BRANCH_MANAGER','DEPARTMENT_LEAD') AND gspace_notify_scope(u."roleKey",u."branchId",u."leadIds",e."branchId",(SELECT "departmentId" FROM "User" WHERE "id"=e."recipientId"))))) AS preferred,(u."roleKey"='SYSTEM_ADMIN') AS fallback FROM "NotificationAccess" a JOIN "NotificationUser" u ON u."id"=a."recipientId" JOIN "Assignment" e ON e."id"=a."entityId" WHERE a."entityType"='assignment' AND (EXISTS(SELECT 1 FROM "AssignmentItem" i WHERE i."assignmentId"=e."id" AND i."status"='PENDING'))
UNION ALL
SELECT a."recipientId",a."module",a."entityType",a."entityId",('issue')::text AS "activeKey",('Assignment issue reported')::text AS "title",(e."code"||' has a reported issue.')::text AS "message",('Warning')::text AS "priority",((u."id"=e."issuedById" OR (u."roleKey" IN ('BRANCH_MANAGER','DEPARTMENT_LEAD') AND gspace_notify_scope(u."roleKey",u."branchId",u."leadIds",e."branchId",(SELECT "departmentId" FROM "User" WHERE "id"=e."recipientId"))))) AS preferred,(u."roleKey"='SYSTEM_ADMIN') AS fallback FROM "NotificationAccess" a JOIN "NotificationUser" u ON u."id"=a."recipientId" JOIN "Assignment" e ON e."id"=a."entityId" WHERE a."entityType"='assignment' AND (EXISTS(SELECT 1 FROM "AssignmentItem" i WHERE i."assignmentId"=e."id" AND i."status"='ISSUE_REPORTED'))
UNION ALL
SELECT a."recipientId",a."module",a."entityType",a."entityId",('return')::text AS "activeKey",('Return confirmation required')::text AS "title",(e."code"||' has a pending return.')::text AS "message",('Info')::text AS "priority",((u."id"=e."issuedById" OR (u."roleKey" IN ('BRANCH_MANAGER','DEPARTMENT_LEAD') AND gspace_notify_scope(u."roleKey",u."branchId",u."leadIds",e."branchId",(SELECT "departmentId" FROM "User" WHERE "id"=e."recipientId"))))) AS preferred,(u."roleKey"='SYSTEM_ADMIN') AS fallback FROM "NotificationAccess" a JOIN "NotificationUser" u ON u."id"=a."recipientId" JOIN "Assignment" e ON e."id"=a."entityId" WHERE a."entityType"='assignment' AND (EXISTS(SELECT 1 FROM "AssignmentItem" i WHERE i."assignmentId"=e."id" AND i."status"='RETURN_REQUESTED'))
UNION ALL
SELECT a."recipientId",a."module",a."entityType",a."entityId",('overdue:'||e."dueAt"::text)::text AS "activeKey",('Assignment overdue')::text AS "title",(e."code"||' is past its recorded due date.')::text AS "message",('Warning')::text AS "priority",((u."id"=e."issuedById" OR (u."roleKey" IN ('BRANCH_MANAGER','DEPARTMENT_LEAD') AND gspace_notify_scope(u."roleKey",u."branchId",u."leadIds",e."branchId",(SELECT "departmentId" FROM "User" WHERE "id"=e."recipientId"))))) AS preferred,(u."roleKey"='SYSTEM_ADMIN') AS fallback FROM "NotificationAccess" a JOIN "NotificationUser" u ON u."id"=a."recipientId" JOIN "Assignment" e ON e."id"=a."entityId" WHERE a."entityType"='assignment' AND (e."dueAt"<CURRENT_TIMESTAMP AND EXISTS(SELECT 1 FROM "AssignmentItem" i WHERE i."assignmentId"=e."id" AND i."status" IN ('PENDING','ACCEPTED','ISSUE_REPORTED','RETURN_REQUESTED','TRANSFER_PENDING')))
UNION ALL
SELECT a."recipientId",a."module",a."entityType",a."entityId",('approval')::text AS "activeKey",('Transfer approval required')::text AS "title",(e."code"||' requires approval.')::text AS "message",('Info')::text AS "priority",(true) AS preferred,(false) AS fallback FROM "NotificationAccess" a JOIN "NotificationUser" u ON u."id"=a."recipientId" JOIN "BranchTransfer" e ON e."id"=a."entityId" WHERE a."entityType"='transfer' AND (e."status"='Pending approval' AND u."roleKey" IN ('SYSTEM_ADMIN','COMPANY_ADMIN','ASSET_MANAGER') AND e."senderId"<>u."id")
UNION ALL
SELECT a."recipientId",a."module",a."entityType",a."entityId",('dispatch')::text AS "activeKey",('Transfer ready to dispatch')::text AS "title",(e."code"||' is ready to dispatch.')::text AS "message",('Info')::text AS "priority",((e."senderId"=u."id" OR (u."roleKey" IN ('BRANCH_MANAGER','DEPARTMENT_LEAD') AND gspace_notify_scope(u."roleKey",u."branchId",u."leadIds",e."sourceId",e."sourceDepartmentId")))) AS preferred,(u."roleKey"='SYSTEM_ADMIN') AS fallback FROM "NotificationAccess" a JOIN "NotificationUser" u ON u."id"=a."recipientId" JOIN "BranchTransfer" e ON e."id"=a."entityId" WHERE a."entityType"='transfer' AND (e."status"='Ready to dispatch' AND gspace_notify_scope(u."roleKey",u."branchId",u."leadIds",e."sourceId",e."sourceDepartmentId"))
UNION ALL
SELECT a."recipientId",a."module",a."entityType",a."entityId",(CASE WHEN e."status"='In transit' THEN 'arrival' ELSE 'receipt' END)::text AS "activeKey",(CASE WHEN e."status"='In transit' THEN 'Incoming transfer' ELSE 'Transfer receipt required' END)::text AS "title",(e."code"||CASE WHEN e."status"='In transit' THEN ' is on its way.' ELSE ' needs receipt confirmation.' END)::text AS "message",('Info')::text AS "priority",((u."id"=e."recipientId" OR (u."roleKey" IN ('BRANCH_MANAGER','DEPARTMENT_LEAD') AND gspace_notify_scope(u."roleKey",u."branchId",u."leadIds",e."destinationId",e."destinationDepartmentId")))) AS preferred,(u."roleKey"='SYSTEM_ADMIN') AS fallback FROM "NotificationAccess" a JOIN "NotificationUser" u ON u."id"=a."recipientId" JOIN "BranchTransfer" e ON e."id"=a."entityId" WHERE a."entityType"='transfer' AND (e."status" IN ('In transit','Awaiting receipt','Partially received','Issue reported') AND (u."roleKey" IN ('SYSTEM_ADMIN','COMPANY_ADMIN') OR (u."branchId"=e."destinationId" AND (CASE WHEN u."roleKey"='DEPARTMENT_LEAD' THEN e."destinationDepartmentId"=ANY(u."leadIds") ELSE u."id"=e."recipientId" OR u."roleKey"='BRANCH_MANAGER' END))))
UNION ALL
SELECT a."recipientId",a."module",a."entityType",a."entityId",(CASE WHEN e."onHand"=0 THEN 'empty' ELSE 'low' END)::text AS "activeKey",(CASE WHEN e."onHand"=0 THEN 'Out of stock' ELSE 'Low stock alert' END)::text AS "title",('STK-'||lpad(e."number"::text,5,'0')||' requires replenishment.')::text AS "message",(CASE WHEN e."onHand"=0 THEN 'Critical' ELSE 'Warning' END)::text AS "priority",((u."roleKey" IN ('BRANCH_MANAGER','DEPARTMENT_LEAD') AND gspace_notify_scope(u."roleKey",u."branchId",u."leadIds",(SELECT "branchId" FROM "InventoryLocation" WHERE "id"=e."locationId"),(SELECT "departmentId" FROM "InventoryLocation" WHERE "id"=e."locationId")))) AS preferred,(u."roleKey"='SYSTEM_ADMIN') AS fallback FROM "NotificationAccess" a JOIN "NotificationUser" u ON u."id"=a."recipientId" JOIN "InventoryStock" e ON e."id"=a."entityId" WHERE a."entityType"='stock' AND (e."onHand"=0 OR (e."minimum">0 AND e."onHand"<e."minimum"))
UNION ALL
SELECT a."recipientId",a."module",a."entityType",a."entityId",('warranty:'||e."warrantyEnd"::date::text||':'||CASE WHEN (e."warrantyEnd"::date-(CURRENT_TIMESTAMP AT TIME ZONE 'UTC')::date)<0 THEN 'expired' WHEN (e."warrantyEnd"::date-(CURRENT_TIMESTAMP AT TIME ZONE 'UTC')::date)<=7 THEN '7' WHEN (e."warrantyEnd"::date-(CURRENT_TIMESTAMP AT TIME ZONE 'UTC')::date)<=14 THEN '14' ELSE '30' END)::text AS "activeKey",(CASE WHEN (e."warrantyEnd"::date-(CURRENT_TIMESTAMP AT TIME ZONE 'UTC')::date)<0 THEN 'Warranty expired' ELSE 'Warranty ending' END)::text AS "title",(e."assetCode"||' warranty'||CASE WHEN (e."warrantyEnd"::date-(CURRENT_TIMESTAMP AT TIME ZONE 'UTC')::date)<0 THEN ' has expired.' ELSE ' is due on '||e."warrantyEnd"::date::text||'.' END)::text AS "message",('Warning')::text AS "priority",((u."roleKey" IN ('BRANCH_MANAGER','DEPARTMENT_LEAD') AND gspace_notify_scope(u."roleKey",u."branchId",u."leadIds",e."branchId",e."departmentId"))) AS preferred,(u."roleKey"='SYSTEM_ADMIN') AS fallback FROM "NotificationAccess" a JOIN "NotificationUser" u ON u."id"=a."recipientId" JOIN "Resource" e ON e."id"=a."entityId" WHERE a."entityType"='resource' AND (e."status"<>'RETIRED' AND e."warrantyEnd" IS NOT NULL AND (e."warrantyEnd"::date-(CURRENT_TIMESTAMP AT TIME ZONE 'UTC')::date)<=30)
UNION ALL
SELECT a."recipientId",a."module",a."entityType",a."entityId",('renewal:'||e."renewal"::date::text||':'||CASE WHEN (e."renewal"::date-(CURRENT_TIMESTAMP AT TIME ZONE 'UTC')::date)<0 THEN 'expired' WHEN (e."renewal"::date-(CURRENT_TIMESTAMP AT TIME ZONE 'UTC')::date)<=7 THEN '7' WHEN (e."renewal"::date-(CURRENT_TIMESTAMP AT TIME ZONE 'UTC')::date)<=14 THEN '14' ELSE '30' END)::text AS "activeKey",(CASE WHEN (e."renewal"::date-(CURRENT_TIMESTAMP AT TIME ZONE 'UTC')::date)<0 THEN 'License expired' ELSE 'License renewal' END)::text AS "title",('LIC-'||lpad(e."number"::text,5,'0')||' renewal'||CASE WHEN (e."renewal"::date-(CURRENT_TIMESTAMP AT TIME ZONE 'UTC')::date)<0 THEN ' has expired.' ELSE ' is due on '||e."renewal"::date::text||'.' END)::text AS "message",('Warning')::text AS "priority",((e."ownerId"=u."id" OR (u."roleKey" IN ('BRANCH_MANAGER','DEPARTMENT_LEAD') AND gspace_notify_scope(u."roleKey",u."branchId",u."leadIds",e."branchId",e."departmentId")))) AS preferred,(u."roleKey"='SYSTEM_ADMIN') AS fallback FROM "NotificationAccess" a JOIN "NotificationUser" u ON u."id"=a."recipientId" JOIN "DigitalLicense" e ON e."id"=a."entityId" WHERE a."entityType"='license' AND (e."renewal" IS NOT NULL AND e."start"::date<=(CURRENT_TIMESTAMP AT TIME ZONE 'UTC')::date AND (e."renewal"::date-(CURRENT_TIMESTAMP AT TIME ZONE 'UTC')::date)<=30)
UNION ALL
SELECT a."recipientId",a."module",a."entityType",a."entityId",('full')::text AS "activeKey",('License seats occupied')::text AS "title",('LIC-'||lpad(e."number"::text,5,'0')||' has no available seats.')::text AS "message",('Warning')::text AS "priority",((e."ownerId"=u."id" OR (u."roleKey" IN ('BRANCH_MANAGER','DEPARTMENT_LEAD') AND gspace_notify_scope(u."roleKey",u."branchId",u."leadIds",e."branchId",e."departmentId")))) AS preferred,(u."roleKey"='SYSTEM_ADMIN') AS fallback FROM "NotificationAccess" a JOIN "NotificationUser" u ON u."id"=a."recipientId" JOIN "DigitalLicense" e ON e."id"=a."entityId" WHERE a."entityType"='license' AND ((SELECT count(*) FROM "LicenseSeat" s WHERE s."licenseId"=e."id" AND s."releasedAt" IS NULL)>=e."total")
UNION ALL
SELECT a."recipientId",a."module",a."entityType",a."entityId",('reported')::text AS "activeKey",(CASE WHEN e."priority"='Critical' THEN 'Critical maintenance incident' ELSE 'New maintenance incident' END)::text AS "title",('INC-'||lpad(e."number"::text,5,'0')||' needs service review.')::text AS "message",(CASE WHEN e."priority"='Critical' THEN 'Critical' ELSE 'Info' END)::text AS "priority",((e."reporterId"=u."id" OR (u."roleKey" IN ('BRANCH_MANAGER','DEPARTMENT_LEAD') AND gspace_notify_scope(u."roleKey",u."branchId",u."leadIds",e."originBranchId",e."originDepartmentId")))) AS preferred,(u."roleKey"='SYSTEM_ADMIN') AS fallback FROM "NotificationAccess" a JOIN "NotificationUser" u ON u."id"=a."recipientId" JOIN "MaintenanceIncident" e ON e."id"=a."entityId" WHERE a."entityType"='incident' AND (e."status"='Open')
UNION ALL
SELECT a."recipientId",a."module",a."entityType",a."entityId",('assigned')::text AS "activeKey",('Maintenance assigned')::text AS "title",('INC-'||lpad(e."number"::text,5,'0')||' is assigned to you.')::text AS "message",(CASE WHEN e."priority"='Critical' THEN 'Critical' ELSE 'Info' END)::text AS "priority",(true) AS preferred,(false) AS fallback FROM "NotificationAccess" a JOIN "NotificationUser" u ON u."id"=a."recipientId" JOIN "MaintenanceIncident" e ON e."id"=a."entityId" WHERE a."entityType"='incident' AND (e."status"='In progress' AND e."assigneeId"=u."id")
UNION ALL
SELECT a."recipientId",a."module",a."entityType",a."entityId",('verify')::text AS "activeKey",('Maintenance verification required')::text AS "title",('INC-'||lpad(e."number"::text,5,'0')||' is resolved and needs verification.')::text AS "message",('Info')::text AS "priority",((e."reporterId"=u."id" OR (u."roleKey" IN ('BRANCH_MANAGER','DEPARTMENT_LEAD') AND gspace_notify_scope(u."roleKey",u."branchId",u."leadIds",e."originBranchId",e."originDepartmentId")))) AS preferred,(u."roleKey"='SYSTEM_ADMIN') AS fallback FROM "NotificationAccess" a JOIN "NotificationUser" u ON u."id"=a."recipientId" JOIN "MaintenanceIncident" e ON e."id"=a."entityId" WHERE a."entityType"='incident' AND (e."status"='Resolved')
UNION ALL
SELECT a."recipientId",a."module",a."entityType",a."entityId",('critical')::text AS "activeKey",('Critical incident in progress')::text AS "title",('INC-'||lpad(e."number"::text,5,'0')||' is a critical active incident.')::text AS "message",('Critical')::text AS "priority",((e."reporterId"=u."id" OR (u."roleKey" IN ('BRANCH_MANAGER','DEPARTMENT_LEAD') AND gspace_notify_scope(u."roleKey",u."branchId",u."leadIds",e."originBranchId",e."originDepartmentId")))) AS preferred,(u."roleKey"='SYSTEM_ADMIN') AS fallback FROM "NotificationAccess" a JOIN "NotificationUser" u ON u."id"=a."recipientId" JOIN "MaintenanceIncident" e ON e."id"=a."entityId" WHERE a."entityType"='incident' AND (e."status"='In progress' AND e."priority"='Critical')
UNION ALL
SELECT a."recipientId",a."module",a."entityType",a."entityId",('schedule:'||e."nextDue"::date::text||CASE WHEN (e."nextDue"::date-(CURRENT_TIMESTAMP AT TIME ZONE 'UTC')::date)<0 THEN ':overdue' ELSE ':due' END)::text AS "activeKey",(CASE WHEN (e."nextDue"::date-(CURRENT_TIMESTAMP AT TIME ZONE 'UTC')::date)<0 THEN 'Scheduled maintenance overdue' ELSE 'Scheduled maintenance due' END)::text AS "title",('Preventive service is due on '||e."nextDue"::date::text||'.')::text AS "message",('Warning')::text AS "priority",(u."id"=e."ownerId") AS preferred,(u."roleKey"='SYSTEM_ADMIN') AS fallback FROM "NotificationAccess" a JOIN "NotificationUser" u ON u."id"=a."recipientId" JOIN "MaintenanceSchedule" e ON e."id"=a."entityId" WHERE a."entityType"='schedule' AND (e."active" AND (e."nextDue"::date-(CURRENT_TIMESTAMP AT TIME ZONE 'UTC')::date)<=7 AND NOT EXISTS(SELECT 1 FROM "MaintenanceIncident" i WHERE i."scheduleId"=e."id" AND i."status" IN ('Open','In progress','Resolved')))) c) q
WHERE COALESCE(preferred,false) OR (fallback AND NOT has_preferred);

-- A resolved episode retains history; a condition recurring later receives a new row.
CREATE FUNCTION gspace_notify_sync(kind text DEFAULT NULL, entity text DEFAULT NULL) RETURNS void LANGUAGE plpgsql AS $$
BEGIN
 UPDATE "Notification" n SET "resolvedAt"=CURRENT_TIMESTAMP,"activeKey"=NULL
 WHERE n."activeKey" IS NOT NULL AND (kind IS NULL OR n."entityType"=kind) AND (entity IS NULL OR n."entityId"=entity)
 AND NOT EXISTS(SELECT 1 FROM "NotificationCandidate" c WHERE c."recipientId"=n."recipientId" AND c."entityType"=n."entityType" AND c."entityId"=n."entityId" AND c."activeKey"=n."activeKey");
 INSERT INTO "Notification"("id","recipientId","module","entityType","entityId","activeKey","title","message","priority")
 SELECT gen_random_uuid()::text,c."recipientId",c."module",c."entityType",c."entityId",c."activeKey",c."title",c."message",c."priority" FROM "NotificationCandidate" c
 WHERE (kind IS NULL OR c."entityType"=kind) AND (entity IS NULL OR c."entityId"=entity)
 ON CONFLICT ("recipientId","entityType","entityId","activeKey") DO NOTHING;
END $$;

CREATE FUNCTION gspace_notify_event(kind text,entity text,event_key text,heading text,body text,priority text,recipients text[],actor text DEFAULT NULL) RETURNS void LANGUAGE sql AS $$
 INSERT INTO "Notification"("id","recipientId","module","entityType","entityId","eventKey","title","message","priority")
 SELECT gen_random_uuid()::text,a."recipientId",a."module",a."entityType",a."entityId",event_key,heading,body,priority
 FROM "NotificationAccess" a WHERE a."entityType"=kind AND a."entityId"=entity AND a."recipientId"=ANY(recipients) AND a."recipientId" IS DISTINCT FROM actor
 ON CONFLICT ("recipientId","eventKey") DO NOTHING
$$;

CREATE FUNCTION gspace_notify_approval() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE r "ApprovalRequest"%ROWTYPE;
BEGIN
 SELECT * INTO r FROM "ApprovalRequest" WHERE "id"=NEW."requestId";
 PERFORM gspace_notify_sync('approval',r."id");
 IF NEW."action" LIKE 'REVIEW_%' AND r."status" IN ('APPROVED','REJECTED') THEN
  PERFORM gspace_notify_event('approval',r."id",'approval:'||NEW."id",CASE WHEN r."status"='APPROVED' THEN 'Request approved' ELSE 'Request rejected' END,r."code"||' review is complete.',CASE WHEN r."status"='APPROVED' THEN 'Success' ELSE 'Warning' END,ARRAY[r."requesterId"],NEW."actorId");
 ELSIF NEW."action"='CANCELLED' THEN
  PERFORM gspace_notify_event('approval',r."id",'approval:'||NEW."id",'Request cancelled',r."code"||' was cancelled.','Info',ARRAY(SELECT DISTINCT "reviewerId" FROM "ApprovalReview" WHERE "requestId"=r."id"),NEW."actorId");
 END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER notification_approval_event AFTER INSERT ON "ApprovalEvent" FOR EACH ROW EXECUTE FUNCTION gspace_notify_approval();

CREATE FUNCTION gspace_notify_assignment() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE r "Assignment"%ROWTYPE;
BEGIN
 SELECT * INTO r FROM "Assignment" WHERE "id"=NEW."assignmentId";
 PERFORM gspace_notify_sync('assignment',r."id");
 IF NEW."action" IN ('ACCEPTED','RETURN_VERIFIED','TRANSFER_CANCELLED') THEN
  PERFORM gspace_notify_event('assignment',r."id",'assignment:'||NEW."id",CASE NEW."action" WHEN 'ACCEPTED' THEN 'Assignment confirmed' WHEN 'RETURN_VERIFIED' THEN 'Resource returned' ELSE 'Assignment transfer cancelled' END,r."code"||' was updated.','Success',ARRAY[r."issuedById"],NEW."actorId");
 END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER notification_assignment_event AFTER INSERT ON "AssignmentEvent" FOR EACH ROW EXECUTE FUNCTION gspace_notify_assignment();

CREATE FUNCTION gspace_notify_transfer() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF TG_OP='UPDATE' AND OLD."status"=NEW."status" THEN RETURN NEW; END IF;
 PERFORM gspace_notify_sync('transfer',NEW."id");
 IF TG_OP='UPDATE' AND NEW."status" IN ('Ready to dispatch','Rejected','Cancelled','In transit','Partially received','Issue reported','Completed') THEN
  PERFORM gspace_notify_event('transfer',NEW."id",'transfer:'||NEW."id"||':'||NEW."status"||':'||NEW."updatedAt"::text,
   'Transfer · '||NEW."status",NEW."code"||' is now '||lower(NEW."status")||'.',
   CASE WHEN NEW."status" IN ('Rejected','Issue reported') THEN 'Warning' WHEN NEW."status"='Completed' THEN 'Success' ELSE 'Info' END,
   ARRAY[NEW."senderId"],NULL);
 END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER notification_transfer_change AFTER INSERT OR UPDATE OF "status" ON "BranchTransfer" FOR EACH ROW EXECUTE FUNCTION gspace_notify_transfer();

CREATE FUNCTION gspace_notify_maintenance() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE r "MaintenanceIncident"%ROWTYPE;
BEGIN
 SELECT * INTO r FROM "MaintenanceIncident" WHERE "id"=NEW."incidentId";
 PERFORM gspace_notify_sync('incident',r."id");
 IF r."scheduleId" IS NOT NULL THEN PERFORM gspace_notify_sync('schedule',r."scheduleId"); END IF;
 IF NEW."action" IN ('RESOLVED','CLOSED','CANCELLED','REOPENED') THEN
  PERFORM gspace_notify_event('incident',r."id",'incident:'||NEW."id",'Maintenance · '||lower(NEW."action"),'INC-'||lpad(r."number"::text,5,'0')||' was updated.',CASE WHEN NEW."action"='CLOSED' THEN 'Success' ELSE 'Info' END,ARRAY[r."reporterId",r."assigneeId"],NEW."actorId");
 END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER notification_maintenance_event AFTER INSERT ON "MaintenanceEvent" FOR EACH ROW EXECUTE FUNCTION gspace_notify_maintenance();

CREATE FUNCTION gspace_notify_state() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF TG_TABLE_NAME='LicenseSeat' THEN PERFORM gspace_notify_sync('license',NEW."licenseId");
 ELSE PERFORM gspace_notify_sync(TG_ARGV[0],NEW."id"); END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER notification_stock_change AFTER INSERT OR UPDATE OF "onHand","minimum" ON "InventoryStock" FOR EACH ROW EXECUTE FUNCTION gspace_notify_state('stock');
CREATE TRIGGER notification_license_change AFTER INSERT OR UPDATE OF "renewal","ownerId","total" ON "DigitalLicense" FOR EACH ROW EXECUTE FUNCTION gspace_notify_state('license');
CREATE TRIGGER notification_seat_change AFTER INSERT OR UPDATE OF "releasedAt" ON "LicenseSeat" FOR EACH ROW EXECUTE FUNCTION gspace_notify_state('license');
CREATE TRIGGER notification_schedule_change AFTER INSERT OR UPDATE OF "nextDue","active" ON "MaintenanceSchedule" FOR EACH ROW EXECUTE FUNCTION gspace_notify_state('schedule');
CREATE TRIGGER notification_resource_warranty AFTER UPDATE OF "warrantyEnd" ON "Resource" FOR EACH ROW WHEN (OLD."warrantyEnd" IS DISTINCT FROM NEW."warrantyEnd") EXECUTE FUNCTION gspace_notify_state('resource');

CREATE FUNCTION gspace_notify_system() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF TG_TABLE_NAME='DiagnosticEvent' THEN
  IF NEW."severity"='Critical' THEN PERFORM gspace_notify_event('diagnostic',NEW."id",'diagnostic:'||NEW."id",'Critical system error','A critical API diagnostic was recorded.','Critical',ARRAY(SELECT "id" FROM "NotificationUser" WHERE "roleKey"='SYSTEM_ADMIN'),NULL); END IF;
 ELSE
  IF NEW."action" IN ('ADMIN_PASSWORD_RESET_REQUESTED','AUTH_SESSION_REVOKED','ADMIN_ROLE_UPDATED','ADMIN_ROLE_PERMISSIONS_UPDATED') AND NEW."success" THEN
   PERFORM gspace_notify_event('security',NEW."id",'security:'||NEW."id",'Security event','A security-sensitive administrative operation was recorded.','Warning',ARRAY(SELECT "id" FROM "NotificationUser" WHERE "roleKey"='SYSTEM_ADMIN'),NEW."actorUserId");
  END IF;
 END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER notification_diagnostic_event AFTER INSERT ON "DiagnosticEvent" FOR EACH ROW EXECUTE FUNCTION gspace_notify_system();
CREATE TRIGGER notification_security_event AFTER INSERT ON "SecurityAuditEvent" FOR EACH ROW EXECUTE FUNCTION gspace_notify_system();
