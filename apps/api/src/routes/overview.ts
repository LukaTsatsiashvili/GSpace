import { openApprovalStates, openTransferStates, openMaintenanceStates } from '../services/lifecycle-states.js';
import { Router } from 'express';
import { Prisma } from '@prisma/client';
import { db } from '../db.js';
import { principal, requireAuth } from '../security/auth.js';
import { currentCustodyByResource } from './resource-custody.js';
import { z } from 'zod';

const router = Router();
const status = z.enum(['AVAILABLE','ASSIGNED','IN_TRANSFER','IN_MAINTENANCE','RETIRED']);
const query = z.object({ status: status.optional() }).strict();
router.use(requireAuth, (_req,res,next) => {
  if (!['SYSTEM_ADMIN','COMPANY_ADMIN'].includes(principal(res).roleKey)) {
    res.status(403).json({error:{code:'FORBIDDEN',message:'Overview is restricted to central administrators'}});
    return;
  }
  res.setHeader('Cache-Control','private, no-store');
  next();
});

router.get('/', async (req,res,next) => {
  try {
    const {status:filter} = query.parse(req.query);
    const a = principal(res);
    const has = (permission:string) => a.permissions.some(p=>p===permission);
    const now = new Date();
    const start = new Date(Date.UTC(now.getUTCFullYear(),now.getUTCMonth()-11,1));
    const months = Array.from({length:12},(_,i)=>new Date(Date.UTC(start.getUTCFullYear(),start.getUTCMonth()+i,1)));
    const result = await db.$transaction(async t=>{
      const assets = has('assets.view') ? await t.resource.groupBy({by:['status'],_count:{_all:true}}) : null;
      const counts = assets ? {
        total:assets.reduce((n,r)=>n+r._count._all,0),
        assigned:assets.find(r=>r.status==='ASSIGNED')?._count._all??0,
        available:assets.find(r=>r.status==='AVAILABLE')?._count._all??0,
        retired:assets.find(r=>r.status==='RETIRED')?._count._all??0,
        active:assets.filter(r=>r.status!=='RETIRED').reduce((n,r)=>n+r._count._all,0),
        inTransfer:assets.find(r=>r.status==='IN_TRANSFER')?._count._all??0,
        inMaintenance:assets.find(r=>r.status==='IN_MAINTENANCE')?._count._all??0
      } : null;
      // This is a registration trend for surviving register entries, not a
      // reconstructed historical asset balance. Deleted records are excluded.
      const trend = assets ? await Promise.all(months.map(async month=>{
        const end=new Date(Date.UTC(month.getUTCFullYear(),month.getUTCMonth()+1,1));
        return {month:month.toISOString().slice(0,7),value:await t.resource.count({where:{createdAt:{gte:month,lt:end}}})};
      })) : null;
      // Approval reviewers may see only their own/participating requests unless
      // they also have company-wide configure or audit access.
      const approvalScope:Prisma.ApprovalRequestWhereInput=has('approvals.configure')||has('audit.view')?{}:{OR:[{requesterId:a.userId},{reviews:{some:{reviewerId:a.userId}}}]};
      const pending = {
        assignments:has('assignments.manage')?await t.assignmentItem.count({where:{status:{in:['PENDING','ISSUE_REPORTED','RETURN_REQUESTED']}}}):null,
        approvals:has('approvals.review')||has('approvals.configure')?await t.approvalRequest.count({where:{AND:[approvalScope,{status:{in:openApprovalStates()}}]}}):null,
        transfers:has('transfers.manage')?await t.branchTransfer.count({where:{status:{in:openTransferStates()}}}):null,
        maintenance:has('maintenance.manage')?await t.maintenanceIncident.count({where:{status:{in:openMaintenanceStates()}}}):null
      };
      const rows = assets ? await t.resource.findMany({
        where:filter?{status:filter}:{},take:8,orderBy:[{updatedAt:'desc'},{id:'desc'}],
        select:{id:true,assetCode:true,name:true,category:true,status:true,branch:{select:{name:true}},department:{select:{name:true}},updatedAt:true}
      }) : null;
      // Match the existing Audit & Diagnostics role and category restriction.
      // Do not expose payload, snapshots, identities of targets or financial fields.
      const activity = has('audit.view')
        ? await t.$queryRaw<{id:string;createdAt:Date;action:string;module:string}[]>(Prisma.sql`SELECT "id","createdAt","action","module" FROM "AuditRead" WHERE "category"='business' AND "success"=true AND "module" IN ('Resources','Assignments','Requests & Approvals','Transfers','Inventory','Licenses & Subscriptions','Maintenance') ORDER BY "createdAt" DESC,"id" DESC LIMIT 6`)
        : null;
      const custody=has('assignments.manage')?await currentCustodyByResource((rows??[]).filter(r=>['ASSIGNED','IN_MAINTENANCE'].includes(r.status)).map(r=>r.id),t):null;
      return {counts,trend,pending,rows,activity,custody};
    },{isolationLevel:Prisma.TransactionIsolationLevel.RepeatableRead});
    res.json({
      counts:result.counts,trend:result.trend,pending:result.pending,activity:result.activity,
      assets:result.rows?.map(r=>({id:r.id,assetCode:r.assetCode,name:r.name,category:r.category,status:r.status,
        branch:r.branch.name,department:r.department?.name??null,updatedAt:r.updatedAt,
        assigned:result.custody?.get(r.id)?.userName??null}))??null,
      custodyVisible:result.custody!==null,
      asOf:now.toISOString()
    });
  } catch(err) {next(err);}
});
export default router;
