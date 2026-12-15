import type { ApprovalRequestStatus, ApprovalFulfillmentType } from '@prisma/client';

// Initial projection only: operational execution records will become the
// authoritative source for later progress, completion and correction.
export function initialFulfillmentStatus(approval:ApprovalRequestStatus,type:ApprovalFulfillmentType){
  if(approval==='REJECTED'||approval==='CANCELLED')return 'NOT_APPLICABLE';
  if(approval!=='APPROVED')return 'AWAITING_APPROVAL';
  if(type==='UNCLASSIFIED')return 'REVIEW_REQUIRED';
  if(type==='APPROVAL_ONLY')return 'COMPLETED';
  return 'NOT_STARTED';
}
