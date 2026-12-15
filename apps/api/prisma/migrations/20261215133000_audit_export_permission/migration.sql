-- Approved D15/D28: Company Administrator has business audit read access;
-- exporting audit is a separate, explicitly delegated permission.
INSERT INTO "Permission" ("id","key","description")
VALUES ('ba74cb90-e889-4ea5-bd45-96d5c40706bc','audit.export','Export authorized audit and diagnostic records')
ON CONFLICT ("key") DO NOTHING;
INSERT INTO "RolePermission" ("roleId","permissionId")
SELECT r."id",p."id" FROM "Role" r CROSS JOIN "Permission" p
WHERE (r."key"='SYSTEM_ADMIN' AND p."key"='audit.export')
   OR (r."key"='COMPANY_ADMIN' AND p."key"='audit.view')
ON CONFLICT DO NOTHING;
-- Do not silently grant exports to existing report exporters or revoke other
-- existing grants. Legacy auditor security/financial grants need owner review.
