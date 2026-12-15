import assert from 'node:assert/strict';
import { test } from 'node:test';
import { openCustodyStates, openMaintenanceStates, openTransferStates, openApprovalStates } from './lifecycle-states.js';

test('open lifecycle sets retain unresolved obligations and exclude terminal states', () => {
 assert.deepEqual(openCustodyStates(), ['PENDING','ACCEPTED','ISSUE_REPORTED','RETURN_REQUESTED','TRANSFER_PENDING']);
 assert.deepEqual(openMaintenanceStates(), ['Open','In progress','Resolved']);
 assert.deepEqual(openTransferStates(), ['Pending approval','Ready to dispatch','In transit','Awaiting receipt','Partially received','Issue reported']);
 assert.deepEqual(openApprovalStates(), ['PENDING','CHANGES_REQUESTED']);
});
test('callers cannot mutate lifecycle policy for subsequent queries', () => {
 for (const factory of [openCustodyStates,openMaintenanceStates,openTransferStates,openApprovalStates]) {
   const baseline=factory();
   factory().pop();
   assert.deepEqual(factory(),baseline);
 }
});
