import { Prisma } from '@prisma/client';
import { Router, type Request, type Response, type NextFunction } from 'express';
import { z } from 'zod';
import { db } from '../db.js';
import { canLoginUser, effectivePermissions, leadAccessInclude, leadDepartments } from '../security/organization-policy.js';
import { openMaintenanceStates } from '../services/lifecycle-states.js';
import { principal, requireAuth, type AuthPrincipal } from '../security/auth.js';
import { departmentManager, departmentIds, resourceDepartmentScope } from '../security/department-scope.js';
const router=Router();
const central=(a:AuthPrincipal)=>['SYSTEM_ADMIN','COMPANY_ADMIN'].includes(a.roleKey);
const scope=(a:AuthPrincipal):Prisma.DigitalLicenseWhereInput=>central(a)?{}:departmentManager(a)?{branchId:a.branchId,departmentId:{in:departmentIds(a)},department:{branchId:a.branchId}}:{branchId:a.branchId};
class LicenseError extends Error{constructor(public status:number,message:string){super(message);}}
function check(ok:unknown,message:string,status=409):asserts ok{if(!ok)throw new LicenseError(status,message);}
const run=(fn:(req:Request,res:Response)=>Promise<void>)=>(req:Request,res:Response,next:NextFunction)=>{void fn(req,res).catch(e=>{if(e instanceof LicenseError)res.status(e.status).json({error:{message:e.message}});else if(e instanceof Prisma.PrismaClientKnownRequestError&&['P2002','P2003','P2034'].includes(e.code))res.status(409).json({error:{message:'Concurrent change or duplicate seat. Refresh and retry.'}});else next(e);});};
const tx=<T>(fn:(t:Prisma.TransactionClient)=>Promise<T>)=>db.$transaction(fn,{isolationLevel:Prisma.TransactionIsolationLevel.Serializable});
const id=z.string().uuid();
const name=z.string().trim().min(1).max(160);
const date=z.string().regex(/^\d{4}-\d{2}-\d{2}$/).refine(s=>{const d=new Date(s+'T00:00:00Z');return Number.isFinite(d.getTime())&&d.toISOString().slice(0,10)===s;},'Invalid date');
const dateOnly=(d:Date)=>d.toISOString().slice(0,10);
const atDate=(s:string)=>new Date(s+'T00:00:00Z');
const day=86400000;
const today=()=>dateOnly(new Date());
const status=(d:Date|null,start?:Date)=>start&&dateOnly(start)>today()?'Scheduled':!d?'Active':dateOnly(d)<today()?'Expired':d.getTime()-atDate(today()).getTime()<=30*day?'Renewal soon':'Active';
const form=z.object({name,vendor:name,edition:z.string().trim().max(160).default(''),model:z.enum(['Individual','Multi-user','Device-bound']),total:z.number().int().min(1).max(100000),amount:z.string().regex(/^\d{1,12}(\.\d{1,2})?$/),currency:z.enum(['GEL','USD','EUR']),billing:z.enum(['Monthly','Quarterly','Yearly','Custom','One-time']),start:date,renewal:date.nullable(),autoRenew:z.boolean(),branchId:id,departmentId:id.nullable(),ownerId:id}).strict().superRefine((v,ctx)=>{
 if(v.model==='Individual'&&v.total!==1)ctx.addIssue({code:'custom',message:'Individual licenses have one seat'});
 if(v.renewal&&v.renewal<v.start)ctx.addIssue({code:'custom',message:'Renewal cannot precede start'});
 if(v.billing==='One-time'?v.autoRenew:!v.renewal)ctx.addIssue({code:'custom',message:'Check billing and renewal date'});
});
const ownerInclude={branch:true,role:{include:{grants:{include:{permission:true}}}},ledDepartments:leadAccessInclude} satisfies Prisma.UserInclude;
type Owner=Prisma.UserGetPayload<{include:typeof ownerInclude}>;
const ownerHasAuthority=(u:Owner)=>!['EMPLOYEE','AUDITOR','ASSET_MANAGER'].includes(u.role.key)&&canLoginUser(u)&&effectivePermissions(u,u.role.grants.map(g=>g.permission.key)).includes('licenses.manage');
const centralOwner=(u:Owner)=>['SYSTEM_ADMIN','COMPANY_ADMIN'].includes(u.role.key);
const ownerEligible=(u:Owner,l:{branchId:string;departmentId:string|null})=>ownerHasAuthority(u)&&(centralOwner(u)||(u.branchId===l.branchId&&(!l.departmentId||u.departmentId===l.departmentId)&&(u.role.key!=='DEPARTMENT_LEAD'||!!l.departmentId&&leadDepartments(u).includes(l.departmentId))));
const deviceReady:Prisma.ResourceWhereInput={status:{notIn:['RETIRED','IN_TRANSFER','IN_MAINTENANCE']},maintenanceIncidents:{none:{status:{in:openMaintenanceStates()}}}};
const include={branch:{select:{name:true,active:true}},department:{select:{name:true,active:true,branchId:true}},owner:{include:ownerInclude},seats:{orderBy:{assignedAt:'desc' as const}}} satisfies Prisma.DigitalLicenseInclude;
type License=Prisma.DigitalLicenseGetPayload<{include:typeof include}>;
const code=(n:number)=>'LIC-'+String(n).padStart(5,'0');
function view(l:License){return {id:l.id,code:code(l.number),name:l.name,vendor:l.vendor,edition:l.edition,model:l.model,total:l.total,assigned:l.seats.filter(s=>!s.releasedAt).length,amount:l.amount.toString(),currency:l.currency,billing:l.billing,start:dateOnly(l.start),renewal:l.renewal?dateOnly(l.renewal):null,autoRenew:l.autoRenew,ownerId:l.ownerId,owner:ownerEligible(l.owner,l)?l.owner.fullName:'Owner requires review',ownerNeedsReview:!ownerEligible(l.owner,l),branchId:l.branchId,branch:l.branch.name,departmentId:l.departmentId,department:l.department?.name??null,status:status(l.renewal,l.start),updated:l.updatedAt.toISOString(),activeScope:l.branch.active&&(!l.department||l.department.active&&l.department.branchId===l.branchId),seats:l.seats.map(s=>({id:s.id,targetId:s.targetId,targetName:s.targetName,assignedAt:s.assignedAt.toISOString(),releasedAt:s.releasedAt?.toISOString()??null}))};}
async function audit(t:Prisma.TransactionClient,a:AuthPrincipal,action:string,details:object){await t.securityAuditEvent.create({data:{actorUserId:a.userId,action:'LICENSE_'+action,success:true,details:JSON.stringify(details)}});}
async function load(t:Prisma.TransactionClient,a:AuthPrincipal,licenseId:string){const l=await t.digitalLicense.findFirst({where:{id:licenseId,...scope(a)},include});check(l,'License unavailable or outside your scope',404);return l;}
async function validateOwner(t:Prisma.TransactionClient,v:{ownerId:string;branchId:string;departmentId:string|null}){
 const u=await t.user.findUnique({where:{id:v.ownerId},include:ownerInclude});
 check(u&&ownerEligible(u,v),'Choose an active, login-eligible owner with license management authority in this scope',400);
}
function writable(l:License){check(l.branch.active&&(!l.department||l.department.active&&l.department.branchId===l.branchId),'License location requires review');}
router.use(requireAuth);
router.use((_req,res,next)=>{const a=principal(res);if(a.roleKey==='EMPLOYEE'||!a.permissions.includes('licenses.manage')){res.status(403).json({error:{message:'License access denied'}});return;}next();});
router.get('/',run(async(_req,res)=>{
 const a=principal(res);
 const branchWhere:Prisma.BranchWhereInput={active:true,...(central(a)?{}:{id:a.branchId})};
 const depWhere:Prisma.DepartmentWhereInput={active:true,branch:branchWhere,...(departmentManager(a)?{id:{in:departmentIds(a)}}:{})};
 const locationWhere={branch:branchWhere,...(departmentManager(a)?{departmentId:{in:departmentIds(a)}}:{})};
 const [licenses,branches,departments,people,devices,ownerCandidates]=await Promise.all([
 db.digitalLicense.findMany({where:scope(a),include,orderBy:{number:'desc'}}),
 db.branch.findMany({where:branchWhere,select:{id:true,name:true,code:true},orderBy:{name:'asc'}}),
 db.department.findMany({where:depWhere,select:{id:true,name:true,branchId:true},orderBy:{name:'asc'}}),
 db.user.findMany({where:{...locationWhere,active:true},select:{id:true,fullName:true,branchId:true,departmentId:true},orderBy:{fullName:'asc'}}),
 db.resource.findMany({where:{...locationWhere,...resourceDepartmentScope(a),resourceType:'Physical Asset',status:{notIn:['RETIRED','IN_TRANSFER']}},select:{id:true,name:true,assetCode:true,branchId:true,departmentId:true,status:true,maintenanceIncidents:{where:{status:{in:openMaintenanceStates()}},select:{id:true},take:1}},orderBy:{name:'asc'}}),
 db.user.findMany({where:{active:true,OR:[{...locationWhere},{role:{key:{in:['SYSTEM_ADMIN','COMPANY_ADMIN']}}}]},include:ownerInclude,orderBy:{fullName:'asc'}})
 ]);
 const owners=ownerCandidates.filter(ownerHasAuthority).map(u=>({id:u.id,fullName:u.fullName,branchId:u.branchId,departmentId:u.departmentId,global:centralOwner(u),departmentIds:u.role.key==='DEPARTMENT_LEAD'?leadDepartments(u):null}));
 res.json({licenses:licenses.map(view),branches,departments,people,owners,devices:devices.map(({status,maintenanceIncidents,...device})=>({...device,canAllocate:status!=='IN_MAINTENANCE'&&maintenanceIncidents.length===0})),departmentLead:departmentManager(a),canExport:a.permissions.includes('reports.export')});
}));
router.post('/',run(async(req,res)=>{
 const a=principal(res),v=form.parse(req.body);
 check(central(a)||v.branchId===a.branchId,'Branch access denied',403);
 check(!departmentManager(a)||!!v.departmentId&&departmentIds(a).includes(v.departmentId),'Department access denied',403);
 const l=await tx(async t=>{
 check(await t.branch.findFirst({where:{id:v.branchId,active:true}}),'Choose an active branch',400);
 if(v.departmentId)check(await t.department.findFirst({where:{id:v.departmentId,branchId:v.branchId,active:true}}),'Invalid department',400);
 await validateOwner(t,v);
 const row=await t.digitalLicense.create({data:{...v,amount:new Prisma.Decimal(v.amount),start:atDate(v.start),renewal:v.renewal?atDate(v.renewal):null}});
 await audit(t,a,'CREATED',{licenseId:row.id,code:code(row.number),branchId:v.branchId,departmentId:v.departmentId,ownerId:v.ownerId,model:v.model,total:v.total,amount:v.amount,currency:v.currency,billing:v.billing});return row;});
 res.status(201).json({id:l.id});
}));
router.post('/:id/settings',run(async(req,res)=>{
 const a=principal(res),licenseId=id.parse(req.params.id);
 const v=z.object({name,vendor:name,edition:z.string().trim().max(160),total:z.number().int().min(1).max(100000),amount:z.string().regex(/^\d{1,12}(\.\d{1,2})?$/),currency:z.enum(['GEL','USD','EUR']),billing:z.enum(['Monthly','Quarterly','Yearly','Custom','One-time']),renewal:date.nullable(),autoRenew:z.boolean(),ownerId:id,capacityReason:z.string().trim().max(1000).optional(),expectedUpdated:z.string().datetime()}).strict().parse(req.body);
 await tx(async t=>{const l=await load(t,a,licenseId);writable(l);check(l.updatedAt.toISOString()===v.expectedUpdated,'License changed; refresh and retry');check(l.model!=='Individual'||v.total===1,'Individual licenses have one seat',400);check(v.total>=l.seats.filter(s=>!s.releasedAt).length,'Release seats before reducing capacity');check(v.total===l.total||!!v.capacityReason,'Document the reason for changing capacity',400);check(!v.renewal||v.renewal>=dateOnly(l.start),'Renewal cannot precede start',400);check(v.billing==='One-time'?!v.autoRenew:!!v.renewal,'Check billing and renewal date',400);await validateOwner(t,{...l,ownerId:v.ownerId});
 const {expectedUpdated,capacityReason,...values}=v;await t.digitalLicense.update({where:{id:l.id},data:{...values,amount:new Prisma.Decimal(v.amount),renewal:v.renewal?atDate(v.renewal):null}});await audit(t,a,'UPDATED',{licenseId:l.id,before:{name:l.name,vendor:l.vendor,edition:l.edition,total:l.total,amount:l.amount.toString(),currency:l.currency,billing:l.billing,renewal:l.renewal,autoRenew:l.autoRenew,ownerId:l.ownerId},after:values,...(v.total!==l.total?{capacityReason}: {})});});res.json({ok:true});
}));
router.post('/:id/seats',run(async(req,res)=>{
 const a=principal(res),licenseId=id.parse(req.params.id),v=z.object({targetId:id,confirmed:z.literal(true),purpose:z.string().trim().min(1).max(1000),reference:z.string().trim().max(160).optional()}).strict().parse(req.body);
 await tx(async t=>{const l=await load(t,a,licenseId);writable(l);check(ownerEligible(l.owner,l),'Resolve the license owner eligibility before new allocations');check(dateOnly(l.start)<=today()&&status(l.renewal)!=='Expired','License is not currently valid');check(l.seats.filter(s=>!s.releasedAt).length<l.total,'No available seats');check(!l.seats.some(s=>s.targetId===v.targetId&&!s.releasedAt),'Recipient already has a seat');
 const where={id:v.targetId,branchId:l.branchId,...(l.departmentId?{departmentId:l.departmentId}:{})};
 let targetName:string;
 if(l.model==='Device-bound'){const target=await t.resource.findFirst({where:{AND:[where,resourceDepartmentScope(a)],resourceType:'Physical Asset',...deviceReady}});check(target,'Choose an eligible physical resource in the same location; maintenance readiness must be resolved first',400);targetName=target.name+' · '+target.assetCode;}
 else{const target=await t.user.findFirst({where:{...where,active:true}});check(target,'Choose an active employee in the same location',400);targetName=target.fullName;}
 const seat=await t.licenseSeat.create({data:{licenseId:l.id,targetId:v.targetId,targetName}});await t.digitalLicense.update({where:{id:l.id},data:{updatedAt:new Date()}});await audit(t,a,'SEAT_ASSIGNED',{licenseId:l.id,seatId:seat.id,targetId:v.targetId,targetName,vendorConfirmed:true,purpose:v.purpose,reference:v.reference??null});});res.status(201).json({ok:true});
}));
router.post('/:id/seats/:seatId/release',run(async(req,res)=>{
 const a=principal(res),licenseId=id.parse(req.params.id),seatId=id.parse(req.params.seatId),v=z.object({reason:z.string().trim().min(1).max(1000),confirmed:z.literal(true)}).strict().parse(req.body);
 await tx(async t=>{const l=await load(t,a,licenseId);const s=l.seats.find(s=>s.id===seatId&&!s.releasedAt);check(s,'Active seat not found',404);const changed=await t.licenseSeat.updateMany({where:{id:s.id,releasedAt:null},data:{releasedAt:new Date()}});check(changed.count===1,'Seat already released');await t.digitalLicense.update({where:{id:l.id},data:{updatedAt:new Date()}});await audit(t,a,'SEAT_RELEASED',{licenseId:l.id,seatId:s.id,targetId:s.targetId,reason:v.reason,vendorConfirmed:true});});res.json({ok:true});
}));
const cell=(v:unknown)=>{let s=String(v??'');if(/^[\s]*[=+\-@]/.test(s)||/^[\t\r\n]/.test(s))s="'"+s;return '"'+s.replace(/"/g,'""')+'"';};
router.post('/export',run(async(req,res)=>{
 const a=principal(res);check(a.permissions.includes('reports.export'),'Export access denied',403);
 const v=z.object({ids:z.array(id).min(1).max(1000)}).strict().parse(req.body);const ids=[...new Set(v.ids)];
 const csv=await tx(async t=>{const records=await t.digitalLicense.findMany({where:{...scope(a),id:{in:ids}},include});check(records.length===ids.length,'License records not accessible',403);await audit(t,a,'EXPORTED',{count:ids.length});const rows:unknown[][]=[['Code','Product','Vendor','Model','Seats','Assigned','Cost per cycle','Currency','Billing','Start','Renewal','Owner','Branch','Department','Status'],...records.map(l=>{const x=view(l);return [x.code,x.name,x.vendor,x.model,x.total,x.assigned,x.amount,x.currency,x.billing,x.start,x.renewal,x.owner,x.branch,x.department,x.status];})];return rows.map(r=>r.map(cell).join(',')).join('\r\n');});
 res.type('text/csv').attachment('gspace-licenses.csv').send('\uFEFF'+csv);
}));
export default router;
