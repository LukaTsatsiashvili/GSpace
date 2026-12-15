import { openCustodyStates, openMaintenanceStates, openTransferStates } from '../services/lifecycle-states.js';
import { Prisma, type Resource } from '@prisma/client';
import { Router, type Request, type Response, type NextFunction } from 'express';
import { z } from 'zod';
import { db } from '../db.js';
import { principal, requireAuth, requirePermission, type AuthPrincipal } from '../security/auth.js';
import { resourceDepartmentScope, departmentIds, departmentManager } from '../security/department-scope.js';
import { canLoginUser, effectivePermissions, leadAccessInclude, leadDepartments } from '../security/organization-policy.js';
const router=Router();
const active=openMaintenanceStates();
const central=(a:AuthPrincipal)=>['SYSTEM_ADMIN','COMPANY_ADMIN'].includes(a.roleKey);
const scope=(a:AuthPrincipal):Prisma.ResourceWhereInput=>central(a)?{}:{branchId:a.branchId,...resourceDepartmentScope(a)};
const incidentScope=(a:AuthPrincipal):Prisma.MaintenanceIncidentWhereInput=>central(a)?{}:{originBranchId:a.branchId,...(departmentManager(a)?{originDepartmentId:{in:departmentIds(a)}}:{}),resource:scope(a)};
class Fault extends Error{constructor(public status:number,message:string){super(message);}}
function check(v:unknown,m:string,s=409):asserts v{if(!v)throw new Fault(s,m);}
const run=(fn:(req:Request,res:Response)=>Promise<void>)=>(req:Request,res:Response,next:NextFunction)=>{void fn(req,res).catch(e=>{if(e instanceof Fault)res.status(e.status).json({error:{message:e.message}});else if(e instanceof Prisma.PrismaClientKnownRequestError&&['P2002','P2003','P2004','P2034'].includes(e.code))res.status(409).json({error:{message:'Concurrent or conflicting change. Refresh and retry.'}});else next(e);});};
const tx=<T>(f:(t:Prisma.TransactionClient)=>Promise<T>)=>db.$transaction(f,{isolationLevel:Prisma.TransactionIsolationLevel.Serializable});
const id=z.string().uuid(), note=z.string().trim().min(1).max(4000);
const issue=z.enum(['Malfunction','Damage','Missing component','Lost','Other']);
const priority=z.enum(['Low','Medium','High','Critical']);
const condition=z.enum(['Excellent','Good','Fair','Damaged','Poor']);
const currency=z.enum(['GEL','USD','EUR']);
const money=z.string().regex(/^\d{1,12}(\.\d{1,2})?$/).nullable().optional();
const file=z.object({filename:z.string().trim().min(1).max(150).regex(/^[^\/\\\r\n\x00]+$/),mimeType:z.enum(['image/jpeg','image/png','image/webp']),base64:z.string().max(2796204)}).strict();
const photos=z.array(file).max(3).default([]);
function evidence(v:z.infer<typeof photos>){return v.map(f=>{const b=Buffer.from(f.base64,'base64');check(b.length>0&&b.length<=2*1024*1024&&b.toString('base64')===f.base64,'Invalid photo or exceeds 2 MiB',400);const ok=f.mimeType==='image/jpeg'?b[0]===255&&b[1]===216&&b[2]===255:f.mimeType==='image/png'?b.subarray(0,8).equals(Buffer.from([137,80,78,71,13,10,26,10])):b.subarray(0,4).toString()==='RIFF'&&b.subarray(8,12).toString()==='WEBP';check(ok,'Invalid photo format',400);return {filename:f.filename,mimeType:f.mimeType,byteSize:b.length,content:b};});}
const resourceInclude={branch:{select:{name:true,active:true}},department:{select:{name:true,active:true,branchId:true}}} satisfies Prisma.ResourceInclude;
const include={resource:{include:resourceInclude},events:{orderBy:{createdAt:'asc' as const}},evidence:{select:{id:true,filename:true,mimeType:true,byteSize:true}}} satisfies Prisma.MaintenanceIncidentInclude;
type Row=Prisma.MaintenanceIncidentGetPayload<{include:typeof include}>;
const code=(n:number)=>'INC-'+String(n).padStart(5,'0');
const canCost=(a:AuthPrincipal)=>a.permissions.includes('finance.view');
function view(r:Row,a:AuthPrincipal){return {id:r.id,code:code(r.number),resourceId:r.resourceId,assetCode:r.resource.assetCode,resource:r.resource.name,branch:r.originBranchName,department:r.originDepartmentName,branchId:r.originBranchId,departmentId:r.originDepartmentId,issue:r.issue,priority:r.priority,status:r.status,description:r.description,previousStatus:r.previousStatus,reporter:r.reporterName,assigneeId:r.assigneeId,assignee:r.assigneeName,channel:r.channel,provider:r.provider,condition:r.condition,resolution:r.resolution,estimatedCost:canCost(a)?r.estimatedCost?.toString()??null:null,estimatedCurrency:canCost(a)?r.estimatedCurrency:null,actualCost:canCost(a)?r.actualCost?.toString()??null:null,currency:canCost(a)?r.currency:null,reported:r.createdAt.toISOString(),updated:r.updatedAt.toISOString(),closedAt:r.closedAt?.toISOString()??null,resolvedById:r.resolvedById,evidence:r.evidence,events:r.events.map(e=>({id:e.id,action:e.action,actor:e.actorName,note:e.note,at:e.createdAt.toISOString()}))};}
async function log(t:Prisma.TransactionClient,a:AuthPrincipal,r:Row,action:string,note:string=''){await t.maintenanceEvent.create({data:{incidentId:r.id,actorId:a.userId,actorName:a.fullName,action,note}});await t.securityAuditEvent.create({data:{actorUserId:a.userId,action:'MAINTENANCE_'+action,success:true,details:JSON.stringify({incidentId:r.id,resourceId:r.resourceId})}});}
async function resourceLog(t:Prisma.TransactionClient,a:AuthPrincipal,r:Resource,action:string,status:string,condition:string){await t.resourceAuditEvent.create({data:{resourceId:r.id,assetCode:r.assetCode,actorId:a.userId,actorName:a.fullName,action,before:{status:r.status,condition:r.condition},after:{status,condition}}});}
async function lock(t:Prisma.TransactionClient,rid:string){await t.$queryRaw`SELECT "id" FROM "Resource" WHERE "id"=${rid} FOR UPDATE`;}
async function load(t:Prisma.TransactionClient,a:AuthPrincipal,key:string){const r=await t.maintenanceIncident.findFirst({where:{id:key,...incidentScope(a)},include});check(r,'Incident not found',404);await lock(t,r.resourceId);return r;}
const custodyInclude={where:{status:{in:openCustodyStates()}},include:{assignment:{include:{recipient:true}}}} satisfies NonNullable<Exclude<Prisma.ResourceInclude['assignmentItems'],boolean>>;
type CustodyResource=Prisma.ResourceGetPayload<{include:{assignmentItems:typeof custodyInclude}}>;
function custodyState(r:Pick<Resource,'status'|'branchId'|'departmentId'>,items:CustodyResource['assignmentItems'],allowLegacyReportedIssue=false):{eligible:boolean;itemId:string|null}{
 if(r.status==='AVAILABLE')return {eligible:items.length===0,itemId:null};
 const item=items[0];
 const eligible=r.status==='ASSIGNED'&&items.length===1&&!!item&&(item.status==='ACCEPTED'||allowLegacyReportedIssue&&item.status==='ISSUE_REPORTED')&&item.assignment.recipient.active&&item.assignment.recipient.branchId===r.branchId&&item.assignment.recipient.departmentId===r.departmentId;
 return {eligible,itemId:eligible?item.id:null};
}
async function current(t:Prisma.TransactionClient,r:Resource,allowLegacyReportedIssue=false){
 const items=await t.assignmentItem.findMany({where:{resourceId:r.id,status:{in:openCustodyStates()}},include:{assignment:{include:{recipient:true}}}});
 const c=custodyState(r,items,allowLegacyReportedIssue);
 check(c.eligible,'Finish pending handover or reconcile custody first');
 return c.itemId;
}
const userInclude={branch:true,role:{include:{grants:{include:{permission:true}}}},ledDepartments:leadAccessInclude} satisfies Prisma.UserInclude;
type Person=Prisma.UserGetPayload<{include:typeof userInclude}>;
function eligible(p:Person,r:{branchId:string;departmentId:string|null}){
 return !['EMPLOYEE','AUDITOR'].includes(p.role.key)&&canLoginUser(p)&&effectivePermissions(p,p.role.grants.map(g=>g.permission.key)).includes('maintenance.manage')&&
 (['SYSTEM_ADMIN','COMPANY_ADMIN'].includes(p.role.key)||p.branchId===r.branchId&&(p.role.key!=='DEPARTMENT_LEAD'||p.departmentId===r.departmentId&&leadDepartments(p).includes(r.departmentId??'')));
}
async function assignee(t:Prisma.TransactionClient,key:string,r:Resource){
 const p=await t.user.findUnique({where:{id:key},include:userInclude});
 check(p&&eligible(p,r),'Choose an eligible active service assignee',400);
 return p;
}
async function verifyAssignee(t:Prisma.TransactionClient,r:Row){
 const p=r.assigneeId?await t.user.findUnique({where:{id:r.assigneeId},include:userInclude}):null;
 check(p&&eligible(p,r.resource),'Service assignee requires review; reassign to an eligible person first');
}
function writable(r:Row){check(r.resource.branch.active&&(!r.resource.department||r.resource.department.active&&r.resource.department.branchId===r.resource.branchId),'Resource location requires review');}
async function report(t:Prisma.TransactionClient,a:AuthPrincipal,v:{resourceId:string;issue:string;priority:string;description:string;files:ReturnType<typeof evidence>;scheduleId?:string;assignee?:Person}){
 await lock(t,v.resourceId);
 const r=await t.resource.findFirst({where:{AND:[scope(a),{id:v.resourceId,resourceType:'Physical Asset',branch:{active:true},status:{in:['AVAILABLE','ASSIGNED']}}]},include:resourceInclude});check(r,'Select an eligible resource',400);check(!r.department||r.department.active&&r.department.branchId===r.branchId,'Resource location requires review');
 check(!await t.maintenanceIncident.findFirst({where:{resourceId:r.id,status:{in:active}}}),'Resource already has an active incident');
 check(!await t.branchTransferItem.findFirst({where:{resourceId:r.id,transfer:{status:{in:openTransferStates()}}}}),'Finish the open transfer in its source workflow first');
 const custodyItemId=await current(t,r);check(v.issue!=='Damage'||v.files.length,'Damage requires a photo',400);
 // Touch resource under lock so concurrent serializable custody transactions conflict.
 await t.resource.update({where:{id:r.id},data:{updatedAt:new Date()}});
 const row=await t.maintenanceIncident.create({data:{resourceId:r.id,issue:v.issue,priority:v.priority,description:v.description,originBranchId:r.branchId,originDepartmentId:r.departmentId,originBranchName:r.branch.name,originDepartmentName:r.department?.name??null,previousStatus:r.status,custodyItemId,reporterId:a.userId,reporterName:a.fullName,scheduleId:v.scheduleId,assigneeId:v.assignee?.id,assigneeName:v.assignee?.fullName,evidence:{create:v.files}},include});
 await log(t,a,row,'REPORTED');return row;
}
router.use(requireAuth,requirePermission('maintenance.manage'));
router.get('/',run(async(_req,res)=>{
 const a=principal(res);check(a.roleKey!=='EMPLOYEE','Access denied',403);
 const [rows,resources,schedules,people]=await Promise.all([
 db.maintenanceIncident.findMany({where:incidentScope(a),include,orderBy:{number:'desc'}}),
 db.resource.findMany({where:{AND:[scope(a),{resourceType:'Physical Asset',branch:{active:true},OR:[{departmentId:null},{department:{active:true}}],status:{in:['AVAILABLE','ASSIGNED']},maintenanceIncidents:{none:{status:{in:active}}},transferItems:{none:{transfer:{status:{in:openTransferStates()}}}}}]},include:{assignmentItems:custodyInclude,department:{select:{branchId:true}}},orderBy:{name:'asc'}}),
 db.maintenanceSchedule.findMany({where:{resource:scope(a)},include:{resource:{select:{name:true,assetCode:true,branchId:true,departmentId:true}},incidents:{where:{status:{in:active}},select:{id:true}}},orderBy:{nextDue:'asc'}}),
 db.user.findMany({where:{active:true,role:{active:true},OR:[{role:{key:{in:['SYSTEM_ADMIN','COMPANY_ADMIN']}}},...(central(a)?[{}]:[{branchId:a.branchId}])]},include:userInclude,orderBy:{fullName:'asc'}})
 ]);
 const locations=[...resources,...rows.map(r=>r.resource),...schedules.map(s=>s.resource)];
 const reportable=resources.filter(r=>(!r.department||r.department.branchId===r.branchId)&&custodyState(r,r.assignmentItems).eligible).map(({id,name,assetCode,branchId,departmentId})=>({id,name,assetCode,branchId,departmentId}));
 res.json({incidents:rows.map(r=>({...view(r,a),assigneeNeedsReview:['In progress','Resolved'].includes(r.status)&&!people.some(p=>p.id===r.assigneeId&&eligible(p,r.resource))})),resources:reportable,schedules:schedules.map(s=>({id:s.id,resourceId:s.resourceId,resource:s.resource.name,assetCode:s.resource.assetCode,task:s.task,frequency:s.frequency,customDays:s.customDays,ownerId:s.ownerId,owner:s.ownerName,nextDue:s.nextDue.toISOString().slice(0,10),active:s.active,incidentId:s.incidents[0]?.id??null,branchId:s.resource.branchId,departmentId:s.resource.departmentId})),people:people.filter(p=>locations.some(r=>eligible(p,r))).map(p=>({id:p.id,name:p.fullName,branchId:p.branchId,departmentIds:p.role.key==='DEPARTMENT_LEAD'?leadDepartments(p).filter(id=>id===p.departmentId):null,central:['SYSTEM_ADMIN','COMPANY_ADMIN'].includes(p.role.key)})),userId:a.userId,canExport:a.permissions.includes('reports.export'),canCost:canCost(a),canEditCost:canCost(a)&&a.permissions.includes('finance.edit')});
}));
router.post('/',run(async(req,res)=>{const a=principal(res),v=z.object({resourceId:id,issue,priority,description:note,photos}).strict().parse(req.body);const files=evidence(v.photos);const r=await tx(t=>report(t,a,{...v,files}));res.status(201).json({id:r.id});}));
const action=z.discriminatedUnion('action',[
 z.object({action:z.literal('start'),assigneeId:id,channel:z.enum(['Internal team','External provider']),provider:z.string().trim().max(160),estimatedCost:money,estimatedCurrency:currency.optional(),note,updated:z.string().datetime()}).strict(),
 z.object({action:z.literal('reassign'),assigneeId:id,note,updated:z.string().datetime()}).strict(),
 z.object({action:z.literal('resolve'),condition,notes:note,found:z.boolean().default(false),actualCost:money,currency:currency.optional(),photos,updated:z.string().datetime()}).strict(),
 z.object({action:z.enum(['close','reopen','cancel']),note,updated:z.string().datetime()}).strict()
]);
function amount(a:AuthPrincipal,v:string|null|undefined,c:string|undefined){if(v===undefined||v===null)return null;check(canCost(a)&&a.permissions.includes('finance.edit'),'Financial permission required',403);check(c,'Select currency',400);return new Prisma.Decimal(v);}
function nextDue(d:Date,f:string,days:number|null){const n=new Date(d);if(f==='Custom'){n.setUTCDate(n.getUTCDate()+days!);return n;}const months=f==='Monthly'?1:f==='Quarterly'?3:f==='Every 6 months'?6:12;const day=n.getUTCDate();n.setUTCDate(1);n.setUTCMonth(n.getUTCMonth()+months);const last=new Date(Date.UTC(n.getUTCFullYear(),n.getUTCMonth()+1,0)).getUTCDate();n.setUTCDate(Math.min(day,last));return n;}
router.post('/:id/action',run(async(req,res)=>{
 const a=principal(res),key=id.parse(req.params.id),v=action.parse(req.body);
 await tx(async t=>{const r=await load(t,a,key);writable(r);check(r.updatedAt.toISOString()===v.updated,'Incident changed; refresh and retry');
 if(v.action==='start'){
  check(r.status==='Open'&&r.resource.status===r.previousStatus,'Incident is not ready to start');check(await current(t,r.resource,true)===r.custodyItemId,'Custody changed');
  const p=await assignee(t,v.assigneeId,r.resource);check(v.channel!=='External provider'||v.provider,'Provider is required',400);
  const cost=amount(a,v.estimatedCost,v.estimatedCurrency);
  await t.maintenanceIncident.update({where:{id:r.id},data:{status:'In progress',assigneeId:p.id,assigneeName:p.fullName,channel:v.channel,provider:v.provider,estimatedCost:cost,estimatedCurrency:cost===null?null:v.estimatedCurrency}});
  await t.resource.update({where:{id:r.resourceId},data:{status:'IN_MAINTENANCE'}});await resourceLog(t,a,r.resource,'MAINTENANCE_STARTED','IN_MAINTENANCE',r.resource.condition);await log(t,a,r,'STARTED',v.note);
 }else if(v.action==='reassign'){
  check(['In progress','Resolved'].includes(r.status)&&r.resource.status==='IN_MAINTENANCE','Only active service responsibilities can be reassigned');
  const p=await assignee(t,v.assigneeId,r.resource);check(p.id!==r.assigneeId,'Choose a different service assignee',400);
  await t.maintenanceIncident.update({where:{id:r.id},data:{assigneeId:p.id,assigneeName:p.fullName}});
  await log(t,a,r,'REASSIGNED',(r.assigneeName??'Unassigned')+' → '+p.fullName+' · '+v.note);
 }else if(v.action==='resolve'){
  check(r.status==='In progress'&&r.resource.status==='IN_MAINTENANCE','Incident is not in progress');
  await verifyAssignee(t,r);
  check(r.issue!=='Lost'||v.found,'Confirm actual recovery before resolving a lost resource',400);
  const cost=amount(a,v.actualCost,v.currency);
  await t.maintenanceIncident.update({where:{id:r.id},data:{status:'Resolved',condition:v.condition,resolution:v.notes,resolvedById:a.userId,resolvedAt:new Date(),...(v.actualCost!==undefined?{actualCost:cost,currency:cost===null?null:v.currency}:{}),evidence:{create:evidence(v.photos)}}});
  await log(t,a,r,'RESOLVED',v.notes);
 }else if(v.action==='close'){
  check(r.status==='Resolved'&&r.resource.status==='IN_MAINTENANCE'&&r.condition,'Resolve before closing');
  check(!['Damaged','Poor'].includes(r.condition),'Asset is not serviceable; reopen the incident and reconcile before release');
  await verifyAssignee(t,r);
  // Ordinary low-risk verification can be performed separately by the resolver.
  // Lost recovery always requires another authorized verifier.
  if(r.issue==='Lost')check(r.resolvedById&&r.resolvedById!==a.userId,'Lost resource recovery requires an independent verifier',403);
  check(await current(t,{...r.resource,status:r.previousStatus},true)===r.custodyItemId,'Custody requires reconciliation');
  await t.maintenanceIncident.update({where:{id:r.id},data:{status:'Closed',closedAt:new Date()}});
  await t.resource.update({where:{id:r.resourceId},data:{status:r.previousStatus,condition:r.condition}});
  await resourceLog(t,a,r.resource,'MAINTENANCE_CLOSED',r.previousStatus,r.condition);await log(t,a,r,'CLOSED',v.note);
  if(r.scheduleId){const s=await t.maintenanceSchedule.findUniqueOrThrow({where:{id:r.scheduleId}});await t.maintenanceSchedule.update({where:{id:s.id},data:{nextDue:nextDue(new Date(new Date().toISOString().slice(0,10)+'T00:00:00Z'),s.frequency,s.customDays)}});}
 }else if(v.action==='reopen'){
  check(r.status==='Resolved','Only resolved incidents can be reopened');await t.maintenanceIncident.update({where:{id:r.id},data:{status:'In progress',resolution:null,condition:null,resolvedAt:null,resolvedById:null}});await log(t,a,r,'REOPENED',v.note);
 }else{check(r.status==='Open'&&r.issue!=='Lost','Only unstarted non-lost reports can be cancelled');await t.maintenanceIncident.update({where:{id:r.id},data:{status:'Cancelled',closedAt:new Date()}});await log(t,a,r,'CANCELLED',v.note);}
 });res.json({ok:true});
}));
const date=z.string().regex(/^\d{4}-\d{2}-\d{2}$/).refine(v=>{const d=new Date(v+'T00:00:00Z');return Number.isFinite(d.getTime())&&d.toISOString().slice(0,10)===v;});
const scheduleForm=z.object({resourceId:id,task:note,frequency:z.enum(['Monthly','Quarterly','Every 6 months','Yearly','Custom']),customDays:z.number().int().min(1).max(3650).nullable(),nextDue:date,ownerId:id}).strict().refine(v=>v.frequency!=='Custom'||!!v.customDays);
router.post('/schedules',run(async(req,res)=>{const a=principal(res),v=scheduleForm.parse(req.body);const s=await tx(async t=>{const r=await t.resource.findFirst({where:{AND:[scope(a),{id:v.resourceId,resourceType:'Physical Asset',status:{not:'RETIRED'},branch:{active:true}}]}});check(r,'Resource not available',400);const p=await assignee(t,v.ownerId,r);const s=await t.maintenanceSchedule.create({data:{...v,nextDue:new Date(v.nextDue+'T00:00:00Z'),ownerName:p.fullName}});await t.securityAuditEvent.create({data:{actorUserId:a.userId,action:'MAINTENANCE_SCHEDULE_CREATED',success:true,details:JSON.stringify({scheduleId:s.id,resourceId:r.id})}});return s;});res.status(201).json({id:s.id});}));
router.post('/schedules/:id/start',run(async(req,res)=>{const a=principal(res),key=id.parse(req.params.id);const r=await tx(async t=>{const s=await t.maintenanceSchedule.findFirst({where:{id:key,active:true,resource:scope(a)},include:{resource:true}});check(s,'Schedule not found',404);const p=await assignee(t,s.ownerId,s.resource);return report(t,a,{resourceId:s.resourceId,issue:'Other',priority:'Medium',description:s.task,files:[],scheduleId:s.id,assignee:p});});res.status(201).json({id:r.id});}));
router.get('/:id/evidence/:fileId',run(async(req,res)=>{const a=principal(res);const f=await db.maintenanceEvidence.findFirst({where:{id:id.parse(req.params.fileId),incidentId:id.parse(req.params.id),incident:incidentScope(a)}});check(f,'Evidence not found',404);res.setHeader('Cache-Control','private, no-store');res.attachment(f.filename).type('application/octet-stream').send(Buffer.from(f.content));}));
const cell=(v:unknown)=>{let s=String(v??'');if(/^[\s]*[=+\-@]/.test(s)||/^[\t\r\n]/.test(s))s="'"+s;return '"'+s.replace(/"/g,'""')+'"';};
router.post('/export',run(async(req,res)=>{const a=principal(res);check(a.permissions.includes('reports.export'),'Export permission required',403);const ids=[...new Set(z.object({ids:z.array(id).min(1).max(1000)}).strict().parse(req.body).ids)];const rows=await tx(async t=>{const r=await t.maintenanceIncident.findMany({where:{id:{in:ids},...incidentScope(a)},include});check(r.length===ids.length,'Some incidents are inaccessible',403);await t.securityAuditEvent.create({data:{actorUserId:a.userId,action:'MAINTENANCE_EXPORTED',success:true,details:JSON.stringify({count:r.length})}});return r.map(x=>view(x,a));});const output=[['Incident','Asset','Resource','Issue','Priority','Status','Reported','Assignee',...(canCost(a)?['Actual cost','Currency']:[])],...rows.map(r=>[r.code,r.assetCode,r.resource,r.issue,r.priority,r.status,r.reported,r.assignee,...(canCost(a)?[r.actualCost,r.currency]:[])])];res.type('text/csv').attachment('gspace-maintenance.csv').send('\uFEFF'+output.map(r=>r.map(cell).join(',')).join('\r\n'));}));
export default router;
