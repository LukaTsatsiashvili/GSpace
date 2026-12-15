import type { AssignmentItemStatus, ApprovalRequestStatus } from '@prisma/client';

// These sets describe the existing persisted lifecycle, not presentation labels.
// Return fresh arrays for Prisma filters so a caller cannot mutate shared policy.
export const openCustodyStates = (): AssignmentItemStatus[] =>
  ['PENDING','ACCEPTED','ISSUE_REPORTED','RETURN_REQUESTED','TRANSFER_PENDING'];
export const openMaintenanceStates = (): string[] =>
  ['Open','In progress','Resolved'];
export const openTransferStates = (): string[] =>
  ['Pending approval','Ready to dispatch','In transit','Awaiting receipt','Partially received','Issue reported'];
export const openApprovalStates = (): ApprovalRequestStatus[] =>
  ['PENDING','CHANGES_REQUESTED'];
