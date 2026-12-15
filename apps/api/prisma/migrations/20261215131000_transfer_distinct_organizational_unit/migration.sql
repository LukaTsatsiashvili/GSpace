-- Match the approved organizational-unit identity rule, including common areas.
ALTER TABLE "BranchTransfer" DROP CONSTRAINT "BranchTransfer_distinct_location_check";
ALTER TABLE "BranchTransfer" ADD CONSTRAINT "BranchTransfer_distinct_location_check"
CHECK ("sourceId" <> "destinationId" OR "sourceDepartmentId" IS DISTINCT FROM "destinationDepartmentId");
