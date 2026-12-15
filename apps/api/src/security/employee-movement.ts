import type { Prisma } from '@prisma/client';

type Location = { branchId: string; departmentId: string | null };
const openTransfer = ['Pending approval','Ready to dispatch','In transit','Awaiting receipt','Partially received','Issue reported'];
const openMaintenance = ['Open','In progress','Resolved'];
const sameLocation = (a: Location, b: Location) => a.branchId === b.branchId && a.departmentId === b.departmentId;
const withinLocation = (target: Location, scope: Location) =>
  target.branchId === scope.branchId && (scope.departmentId === null || target.departmentId === scope.departmentId);

/** Read current responsibilities within the membership-update transaction.
 * Never move assets or rewrite past transactions as a side effect of moving a person.
 */
export async function employeeMovementBlockers(
  tx: Prisma.TransactionClient, user: Location & { id: string; role: { key: string } }, destination: Location
): Promise<string[]> {
  if (sameLocation(user,destination)) return [];
  const central = ['SYSTEM_ADMIN','COMPANY_ADMIN'].includes(user.role.key);
  const [custody, ownership, seats, transfers, incidents, schedules] = await Promise.all([
    tx.assignmentItem.findMany({
      where:{assignment:{recipientId:user.id},status:{in:['PENDING','ACCEPTED','ISSUE_REPORTED','RETURN_REQUESTED','TRANSFER_PENDING']}},
      select:{resource:{select:{branchId:true,departmentId:true}}}
    }),
    tx.digitalLicense.findMany({where:{ownerId:user.id},select:{branchId:true,departmentId:true}}),
    tx.licenseSeat.findMany({where:{targetId:user.id,releasedAt:null,license:{model:{not:'Device-bound'}}},select:{license:{select:{branchId:true,departmentId:true}}}}),
    tx.branchTransfer.findMany({
      where:{status:{in:openTransfer},OR:[{recipientId:user.id},...(central?[]:[{senderId:user.id}])]},
      select:{recipientId:true,senderId:true,sourceId:true,sourceDepartmentId:true,destinationId:true,destinationDepartmentId:true}
    }),
    central ? Promise.resolve([]) : tx.maintenanceIncident.findMany({where:{assigneeId:user.id,status:{in:openMaintenance}},select:{resource:{select:{branchId:true,departmentId:true}}}}),
    central ? Promise.resolve([]) : tx.maintenanceSchedule.findMany({where:{ownerId:user.id,active:true},select:{resource:{select:{branchId:true,departmentId:true}}}})
  ]);
  const blockers: [boolean,string][] = [
    [custody.some(x=>!sameLocation(destination,x.resource)), 'open resource custody or handover'],
    [ownership.some(x=>!withinLocation(destination,x)), 'license ownership'],
    [seats.some(x=>!withinLocation(destination,x.license)), 'active license allocations'],
    [transfers.some(x=>(x.recipientId===user.id&&!withinLocation(destination,{branchId:x.destinationId,departmentId:x.destinationDepartmentId}))||
      (!central&&x.senderId===user.id&&!withinLocation(destination,{branchId:x.sourceId,departmentId:x.sourceDepartmentId}))), 'open transfer responsibilities'],
    [incidents.some(x=>!withinLocation(destination,x.resource)), 'open maintenance responsibilities'],
    [schedules.some(x=>!withinLocation(destination,x.resource)), 'active maintenance schedules']
  ];
  return blockers.filter(([blocked])=>blocked).map(([,label])=>label);
}
