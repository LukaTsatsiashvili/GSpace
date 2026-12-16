import type { ApprovalRequestStatus, ApprovalFulfillmentType } from '@prisma/client';

// Initial projection only: operational execution records will become the
// authoritative source for later progress, completion and correction.
export function initialFulfillmentStatus(approval:ApprovalRequestStatus,type:ApprovalFulfillmentType,manualCompleted=false,manualConfigured=false){
  if(approval==='REJECTED'||approval==='CANCELLED')return 'NOT_APPLICABLE';
  if(approval!=='APPROVED')return 'AWAITING_APPROVAL';
  if(type==='UNCLASSIFIED')return 'REVIEW_REQUIRED';
  if(type==='APPROVAL_ONLY')return 'COMPLETED';
  if(type==='MANUAL_FULFILLMENT')return manualCompleted?'COMPLETED':manualConfigured?'NOT_STARTED':'REVIEW_REQUIRED';
  return 'NOT_STARTED';
}
