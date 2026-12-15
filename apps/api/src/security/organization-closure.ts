import type { Prisma } from '@prisma/client';

// Use authoritative records rather than notification or dashboard projections.
// The legacy license model has no confirmed termination/archive state.
export async function organizationClosureBlockers(tx: Prisma.TransactionClient, scope: { branchId: string } | { departmentId: string }): Promise<string[]> {
  const branchId = 'branchId' in scope ? scope.branchId : undefined;
  const departmentId = 'departmentId' in scope ? scope.departmentId : undefined;
  const [users, assets] = await Promise.all([
    tx.user.findMany({ where: scope, select: { id: true, active: true } }),
    tx.resource.findMany({ where: scope, select: { id: true, status: true } })
  ]);
  const targetIds = [...users.map(u=>u.id), ...assets.map(a=>a.id)];
  const transferScope: Prisma.BranchTransferWhereInput = branchId
    ? { OR: [{ sourceId: branchId }, { destinationId: branchId }] }
    : { OR: [{ sourceDepartmentId: departmentId! }, { destinationDepartmentId: departmentId! }] };
  const approvalScope: Prisma.ApprovalRequestWhereInput = branchId
    ? { OR: [{ branchId }, { requester: scope }, { beneficiary: scope }] }
    : { OR: [{ requester: scope }, { beneficiary: scope }] };
  const incidentOrigin: Prisma.MaintenanceIncidentWhereInput = branchId
    ? { originBranchId: branchId } : { originDepartmentId: departmentId! };
  const [departments, stock, assignments, transfers, approvals, maintenance, licenses, seats] = await Promise.all([
    branchId ? tx.department.count({ where: { branchId, active: true } }) : Promise.resolve(0),
    tx.inventoryStock.count({ where: { location: scope, onHand: { gt: 0 } } }),
    tx.assignmentItem.count({ where: {
      status: { in: ['PENDING', 'ACCEPTED', 'ISSUE_REPORTED', 'RETURN_REQUESTED', 'TRANSFER_PENDING'] },
      OR: [{ resource: scope }, { assignment: { recipient: scope } }, ...(branchId ? [{ assignment: { branchId } }] : [])]
    } }),
    tx.branchTransfer.count({ where: { ...transferScope, status: { in: ['Pending approval', 'Ready to dispatch', 'In transit', 'Awaiting receipt', 'Partially received', 'Issue reported'] } } }),
    tx.approvalRequest.count({ where: { ...approvalScope, status: { in: ['PENDING', 'CHANGES_REQUESTED'] } } }),
    tx.maintenanceIncident.count({ where: { OR: [incidentOrigin, { resource: scope }], status: { in: ['Open', 'In progress', 'Resolved'] } } }),
    tx.digitalLicense.count({ where: { OR: [scope, { owner: scope }] } }),
    targetIds.length ? tx.licenseSeat.count({ where: { targetId: { in: targetIds }, releasedAt: null } }) : Promise.resolve(0)
  ]);
  const blockers: [boolean,string][] = [
    [users.some(u=>u.active), 'active employees'],
    [assets.some(a=>a.status !== 'RETIRED'), 'non-retired resources'],
    [departments > 0, 'active departments'],
    [stock > 0, 'positive inventory balances'],
    [assignments > 0, 'open assignments or custody'],
    [transfers > 0, 'open transfers'],
    [approvals > 0, 'open approval requests'],
    [maintenance > 0, 'open maintenance incidents'],
    [licenses > 0, 'license ownership requiring reconciliation'],
    [seats > 0, 'unreleased license allocations']
  ];
  return blockers.filter(([blocked])=>blocked).map(([,label])=>label);
}
