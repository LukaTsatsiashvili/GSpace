-- Additive monitoring storage; no existing audit records are modified.
CREATE INDEX "SecurityAuditEvent_createdAt_id_idx" ON "SecurityAuditEvent"("createdAt","id");
CREATE TABLE "DiagnosticEvent" (
  "id" TEXT NOT NULL PRIMARY KEY,
  "requestId" TEXT NOT NULL,
  "service" TEXT NOT NULL,
  "operation" TEXT NOT NULL,
  "errorCode" TEXT NOT NULL,
  "severity" TEXT NOT NULL,
  "statusCode" INTEGER NOT NULL,
  "durationMs" INTEGER NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX "DiagnosticEvent_createdAt_id_idx" ON "DiagnosticEvent"("createdAt","id");
CREATE INDEX "DiagnosticEvent_severity_createdAt_idx" ON "DiagnosticEvent"("severity","createdAt");

-- Legacy audit details are text; tolerate missing or malformed JSON.
CREATE FUNCTION gspace_audit_json(value TEXT) RETURNS JSONB
LANGUAGE plpgsql IMMUTABLE STRICT AS $$
BEGIN
  RETURN value::JSONB;
EXCEPTION WHEN invalid_text_representation THEN
  RETURN NULL;
END;
$$;

-- One canonical row per SecurityAuditEvent. Resource snapshots are attached
-- only when the same actor, resource, action and transaction timestamp match.
-- No backfill or fabricated historical context.
CREATE VIEW "AuditRead" AS
SELECT e."id", e."createdAt", e."action", e."success", e."actorUserId",
  e."targetUserId",
  CASE WHEN e."action" ~ '^(AUTH_|ADMIN_USER_|ADMIN_ROLE_|ADMIN_PASSWORD_|AUDIT_)'
    OR e."action" ~ 'EXPORTED$' THEN 'security' ELSE 'business' END AS "category",
  CASE
    WHEN e."action" ~ '^AUTH_' THEN 'Authentication'
    WHEN e."action" ~ '^ADMIN_' THEN 'Administration'
    WHEN e."action" ~ '^RESOURCE_' THEN 'Resources'
    WHEN e."action" ~ '^ASSIGNMENT' THEN 'Assignments'
    WHEN e."action" ~ '^APPROVAL_' THEN 'Requests & Approvals'
    WHEN e."action" ~ '^TRANSFER' THEN 'Transfers'
    WHEN e."action" ~ '^INVENTORY_' THEN 'Inventory'
    WHEN e."action" ~ '^LICENSE_' THEN 'Licenses & Subscriptions'
    WHEN e."action" ~ '^MAINTENANCE_' THEN 'Maintenance'
    WHEN e."action" ~ '^AUDIT_' THEN 'Audit & Diagnostics'
    ELSE 'Other' END AS "module",
  COALESCE(r."actorName", actor."fullName") AS "actorName",
  target."fullName" AS "targetName",
  COALESCE(p.data->>'assetCode',p.data->>'code',p.data->'details'->>'code',r."assetCode") AS "entityCode",
  COALESCE(p.data->>'resourceId',p.data->>'assignmentId',p.data->>'requestId',
    p.data->>'transferId',p.data->>'stockId',p.data->>'licenseId',p.data->>'incidentId',
    p.data->>'scheduleId',p.data->>'locationId',p.data->'details'->>'typeId',
    p.data->>'id',e."targetUserId") AS "entityId",
  COALESCE(p.data->>'branchId',p.data->'details'->>'branchId',p.data->'after'->>'branchId',
    r."after"->>'branchId',r."before"->>'branchId') AS "branchId",
  p.data AS "payload",
  COALESCE(r."before",p.data->'before',p.data->'details'->'before') AS "beforeData",
  COALESCE(r."after",p.data->'after',p.data->'details'->'after') AS "afterData"
FROM "SecurityAuditEvent" e
LEFT JOIN "User" actor ON actor."id"=e."actorUserId"
LEFT JOIN "User" target ON target."id"=e."targetUserId"
CROSS JOIN LATERAL (SELECT gspace_audit_json(e."details") AS data) p
LEFT JOIN LATERAL (
  SELECT a."actorName",a."assetCode",a."before",a."after"
  FROM "ResourceAuditEvent" a
  WHERE e."action" IN ('RESOURCE_CREATED','RESOURCE_UPDATED','RESOURCE_DELETED')
    AND a."resourceId"=p.data->>'id' AND a."actorId"=e."actorUserId"
    AND a."createdAt"=e."createdAt" AND a."action"=substring(e."action" FROM 10)
  ORDER BY a."id" LIMIT 1
) r ON TRUE;
