-- Existing workflow versions have no reliable evidence of fulfillment intent.
CREATE TYPE "ApprovalFulfillmentType" AS ENUM ('UNCLASSIFIED', 'APPROVAL_ONLY', 'MANUAL_FULFILLMENT', 'RESOURCE_ASSIGNMENT', 'RESOURCE_TRANSFER', 'INVENTORY_FULFILLMENT', 'LICENSE_SUBSCRIPTION', 'MAINTENANCE');
ALTER TABLE "ApprovalTypeVersion" ADD COLUMN "fulfillmentType" "ApprovalFulfillmentType" NOT NULL DEFAULT 'UNCLASSIFIED';
