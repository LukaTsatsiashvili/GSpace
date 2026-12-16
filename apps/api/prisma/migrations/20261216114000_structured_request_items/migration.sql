-- New assignment workflow versions require structured quantities. Existing
-- versions remain unclassified for linked execution, without inferred items.
ALTER TABLE "ApprovalTypeVersion" ADD COLUMN "structuredItemsRequired" BOOLEAN NOT NULL DEFAULT false,
 ADD COLUMN "partialFulfillmentAllowed" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "ApprovalTypeVersion" ADD CONSTRAINT "ApprovalTypeVersion_structured_policy_check"
 CHECK ((NOT "structuredItemsRequired" OR "fulfillmentType"='RESOURCE_ASSIGNMENT') AND (NOT "partialFulfillmentAllowed" OR "structuredItemsRequired"));
ALTER TABLE "ApprovalRequest" ADD COLUMN "itemRevision" INTEGER NOT NULL DEFAULT 1,
 ADD COLUMN "assignmentBeneficiaryDepartmentId" TEXT;
ALTER TABLE "ApprovalRequest" ADD CONSTRAINT "ApprovalRequest_item_revision_check" CHECK ("itemRevision">0);
CREATE TABLE "ApprovalRequestItem" (
 "id" TEXT PRIMARY KEY,
 "requestId" TEXT NOT NULL,
 "revision" INTEGER NOT NULL CHECK ("revision">0),
 "position" INTEGER NOT NULL CHECK ("position">=0 AND "position"<20),
 "categoryId" TEXT NOT NULL,
 "categoryName" TEXT NOT NULL,
 "requestedQuantity" INTEGER NOT NULL CHECK ("requestedQuantity" BETWEEN 1 AND 1000),
 "specification" TEXT NOT NULL DEFAULT '' CHECK (length("specification")<=1000),
 "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
 CONSTRAINT "ApprovalRequestItem_requestId_fkey" FOREIGN KEY ("requestId") REFERENCES "ApprovalRequest"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
 CONSTRAINT "ApprovalRequestItem_categoryId_fkey" FOREIGN KEY ("categoryId") REFERENCES "ResourceCategory"("id") ON DELETE RESTRICT ON UPDATE CASCADE
);
CREATE UNIQUE INDEX "ApprovalRequestItem_requestId_revision_position_key" ON "ApprovalRequestItem"("requestId","revision","position");
CREATE INDEX "ApprovalRequestItem_categoryId_idx" ON "ApprovalRequestItem"("categoryId");
