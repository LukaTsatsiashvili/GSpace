-- Run ONLY against the staging database where 20261201141500_maintenance failed.
-- This does not modify existing business rows or Prisma's migration history.
-- Stop if the migration succeeded, if there is no failed attempt, or if any new table contains records.
BEGIN;
DO $recovery$
DECLARE t TEXT; has_rows BOOLEAN;
BEGIN
 IF EXISTS (SELECT 1 FROM "_prisma_migrations" WHERE migration_name='20261201141500_maintenance' AND finished_at IS NOT NULL AND rolled_back_at IS NULL) THEN
  RAISE EXCEPTION 'Maintenance migration already applied successfully; do not run recovery';
 END IF;
 IF NOT EXISTS (SELECT 1 FROM "_prisma_migrations" WHERE migration_name='20261201141500_maintenance' AND finished_at IS NULL AND rolled_back_at IS NULL) THEN
  RAISE EXCEPTION 'No unresolved failed maintenance migration found';
 END IF;
 FOREACH t IN ARRAY ARRAY['MaintenanceEvidence','MaintenanceEvent','MaintenanceIncident','MaintenanceSchedule'] LOOP
  IF to_regclass(format('%I.%I','public',t)) IS NOT NULL THEN
   EXECUTE format('LOCK TABLE public.%I IN ACCESS EXCLUSIVE MODE',t);
   EXECUTE format('SELECT EXISTS(SELECT 1 FROM public.%I)',t) INTO has_rows;
   IF has_rows THEN RAISE EXCEPTION 'Table % contains records; stop and review manually',t; END IF;
  END IF;
 END LOOP;
END;
$recovery$;
DROP TRIGGER IF EXISTS maintenance_resource_guard ON public."Resource";
DROP TRIGGER IF EXISTS maintenance_custody_guard ON public."AssignmentItem";
DROP TRIGGER IF EXISTS maintenance_user_guard ON public."User";
DROP TRIGGER IF EXISTS maintenance_department_guard ON public."Department";
DROP TRIGGER IF EXISTS maintenance_branch_guard ON public."Branch";
DROP FUNCTION IF EXISTS public.gspace_maintenance_resource_guard();
DROP FUNCTION IF EXISTS public.gspace_maintenance_custody_guard();
DROP FUNCTION IF EXISTS public.gspace_maintenance_user_guard();
DROP FUNCTION IF EXISTS public.gspace_maintenance_department_guard();
DROP FUNCTION IF EXISTS public.gspace_maintenance_branch_guard();
DROP TABLE IF EXISTS public."MaintenanceEvidence";
DROP TABLE IF EXISTS public."MaintenanceEvent";
DROP TABLE IF EXISTS public."MaintenanceIncident";
DROP TABLE IF EXISTS public."MaintenanceSchedule";
COMMIT;
