-- Add the dedicated role; fresh databases receive missing grants from bootstrap seed.
INSERT INTO "Role" ("id","key","name","description","active","protected","updatedAt")
VALUES (gen_random_uuid()::text,'DEPARTMENT_LEAD','Department Lead','Operational manager of appointed office departments',true,false,CURRENT_TIMESTAMP)
ON CONFLICT ("key") DO NOTHING;
INSERT INTO "RolePermission" ("roleId","permissionId")
SELECT r.id,p.id FROM "Role" r CROSS JOIN "Permission" p WHERE r.key='DEPARTMENT_LEAD'
AND p.key IN ('assets.view','assignments.manage','transfers.manage','inventory.manage','maintenance.manage','approvals.request')
ON CONFLICT DO NOTHING;
UPDATE "Role" SET description='Asset-custody directory record; no application login' WHERE key='EMPLOYEE';
WITH promoted AS (
 UPDATE "User" u SET "roleId"=(SELECT id FROM "Role" WHERE key='DEPARTMENT_LEAD'), "updatedAt"=CURRENT_TIMESTAMP
 FROM "Role" r,"Branch" b WHERE u."roleId"=r.id AND r.key='EMPLOYEE' AND u.active AND b.id=u."branchId" AND b.active
 AND (b.kind='OFFICE' OR (b.kind='LEGACY' AND b.code='HEAD_OFFICE'))
 AND EXISTS (SELECT 1 FROM "Department" d WHERE d."leadUserId"=u.id AND d."branchId"=b.id AND d.active)
 RETURNING u.id
)
INSERT INTO "SecurityAuditEvent" ("id","action","success","targetUserId","details")
SELECT gen_random_uuid()::text,'DEPARTMENT_LEAD_ROLE_MIGRATED',true,id,'{"before":"EMPLOYEE","after":"DEPARTMENT_LEAD"}' FROM promoted;
UPDATE "Session" SET "revokedAt"=CURRENT_TIMESTAMP WHERE "revokedAt" IS NULL AND "userId" IN (SELECT u.id FROM "User" u JOIN "Role" r ON r.id=u."roleId" WHERE r.key='DEPARTMENT_LEAD');
