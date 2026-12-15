import { Prisma } from '@prisma/client';
import { Router, type Request, type Response, type NextFunction } from 'express';
import { z } from 'zod';
import { db } from '../db.js';
import { equivalentInventoryUnit } from '../services/inventory-units.js';
import { principal, requireAuth, type AuthPrincipal } from '../security/auth.js';
import { departmentManager, departmentIds } from '../security/department-scope.js';

const router = Router();
const central = (a: AuthPrincipal) => ['SYSTEM_ADMIN','COMPANY_ADMIN'].includes(a.roleKey);
const manage = (a: AuthPrincipal) => a.roleKey !== 'EMPLOYEE' && a.permissions.includes('inventory.manage');
const scope = (a: AuthPrincipal): Prisma.InventoryLocationWhereInput => central(a) ? {} : departmentManager(a) ? {branchId:a.branchId,departmentId:{in:departmentIds(a)}} : {branchId:a.branchId};
const activeScope = (a: AuthPrincipal): Prisma.InventoryLocationWhereInput => ({...scope(a),branch:{active:true,kind:{not:'LEGACY'}},OR:[{departmentId:null},{department:{active:true}}]});
const id = z.string().uuid();
const qty = z.number().int().min(0).max(1000000000);
const name = z.string().trim().min(1).max(120);
const reason = z.string().trim().min(1).max(2000);
const stockCategories = ["Cables & accessories","IT supplies","POS supplies","Office supplies","Printing","Electronics","Store supplies","Cleaning & hygiene","Packaging","Maintenance supplies","Safety supplies","Consumables","Other"] as const;
const measurementUnit = name.regex(/^\p{L}[\p{L}\p{M} ]*$/u,'Enter a measurement unit using letters and spaces only');
class InventoryError extends Error { constructor(public status:number,message:string){super(message);} }
function check(ok:unknown,message:string,status=409): asserts ok {if(!ok)throw new InventoryError(status,message);}
const run = (fn:(req:Request,res:Response)=>Promise<void>) => (req:Request,res:Response,next:NextFunction) => {void fn(req,res).catch(e=>{if(e instanceof InventoryError)res.status(e.status).json({error:{code:'INVENTORY_ERROR',message:e.message}});else if(e instanceof Prisma.PrismaClientKnownRequestError && ['P2002','P2003','P2034'].includes(e.code))res.status(409).json({error:{code:'INVENTORY_CONFLICT',message:'Duplicate record or concurrent change. Reload and retry.'}});else next(e);});};
const tx = <T>(fn:(t:Prisma.TransactionClient)=>Promise<T>)=>db.$transaction(fn,{isolationLevel:Prisma.TransactionIsolationLevel.Serializable});
const locationInclude = {branch:{select:{name:true}},department:{select:{name:true}}} satisfies Prisma.InventoryLocationInclude;
const stockInclude = {location:{include:locationInclude},_count:{select:{movements:true}}} satisfies Prisma.InventoryStockInclude;
type Stock = Prisma.InventoryStockGetPayload<{include:typeof stockInclude}>;
function code(n:number){return 'STK-'+String(n).padStart(5,'0');}
function stockView(s:Stock){return {id:s.id,code:code(s.number),name:s.name,category:s.category,unit:s.unit,onHand:s.onHand,minimum:s.minimum,hasMovements:s._count.movements>0,locationId:s.locationId,location:s.location.name,branchId:s.location.branchId,branch:s.location.branch.name,departmentId:s.location.departmentId,department:s.location.department?.name??null,updated:s.updatedAt.toISOString()};}
const movementInclude = {stock:{include:stockInclude}} satisfies Prisma.InventoryMovementInclude;
type Movement = Prisma.InventoryMovementGetPayload<{include:typeof movementInclude}>;
function movementView(m:Movement){return {id:m.id,date:m.createdAt.toISOString(),action:m.action,item:m.stock.name,code:code(m.stock.number),stockId:m.stockId,branchId:m.stock.location.branchId,branch:m.stock.location.branch.name,department:m.stock.location.department?.name??null,location:m.stock.location.name,performer:m.actorName,recipient:m.recipientName,context:m.reason,originalIssueId:m.originalIssueId,quantity:m.quantity,unit:m.unit,before:m.before,after:m.after};}
async function audit(t:Prisma.TransactionClient,a:AuthPrincipal,action:string,details:object){await t.securityAuditEvent.create({data:{actorUserId:a.userId,action:'INVENTORY_'+action,success:true,details:JSON.stringify(details)}});}
async function load(t:Prisma.TransactionClient,a:AuthPrincipal,stockId:string){const row=await t.inventoryStock.findFirst({where:{id:stockId,location:activeScope(a)},include:stockInclude});check(row,'Stock item unavailable or outside your scope',404);return row;}
router.use(requireAuth);
router.use((_req,res,next)=>{if(!manage(principal(res))){res.status(403).json({error:{message:'Inventory access denied'}});return;}next();});
router.get('/',run(async(_req,res)=>{
 const a=principal(res); const location=scope(a);
 const branchWhere:Prisma.BranchWhereInput={active:true,kind:{not:'LEGACY'},...(central(a)?{}:{id:a.branchId})};
 const departmentWhere:Prisma.DepartmentWhereInput={active:true,branch:branchWhere,...(departmentManager(a)?{id:{in:departmentIds(a)}}:{})};
 const month=new Date();month.setUTCDate(1);month.setUTCHours(0,0,0,0);
 const [locations,stock,movements,totalMovements,issues,branches,departments,people]=await Promise.all([
 db.inventoryLocation.findMany({where:location,include:locationInclude,orderBy:{name:'asc'}}),
 db.inventoryStock.findMany({where:{location},include:stockInclude,orderBy:[{name:'asc'},{id:'asc'}]}),
 db.inventoryMovement.findMany({where:{stock:{location}},include:movementInclude,orderBy:[{createdAt:'desc'},{id:'desc'}],take:200}),
 db.inventoryMovement.count({where:{stock:{location}}}),
 db.inventoryMovement.count({where:{stock:{location},action:'ISSUE',createdAt:{gte:month}}}),
 db.branch.findMany({where:branchWhere,select:{id:true,name:true,code:true,kind:true},orderBy:{name:'asc'}}),
 db.department.findMany({where:departmentWhere,select:{id:true,name:true,branchId:true},orderBy:{name:'asc'}}),
 db.user.findMany({where:{active:true,branch:branchWhere,...(departmentManager(a)?{departmentId:{in:departmentIds(a)}}:{})},select:{id:true,fullName:true,branchId:true,departmentId:true},orderBy:{fullName:'asc'}})
 ]);
 res.json({stockCategories,locations:locations.map(l=>({id:l.id,name:l.name,notes:l.notes,branchId:l.branchId,branch:l.branch.name,departmentId:l.departmentId,department:l.department?.name??null})),stock:stock.map(stockView),movements:movements.map(movementView),totalMovements,issues,branches,departments,people,departmentLead:departmentManager(a),canExport:a.permissions.includes('reports.export')});
}));
router.post('/locations',run(async(req,res)=>{
 const a=principal(res);const v=z.object({branchId:id,departmentId:id.nullable(),name,notes:z.string().trim().max(2000).default('')}).strict().parse(req.body);
 check(central(a)||a.branchId===v.branchId,'Branch access denied',403);
 check(!departmentManager(a)||!!v.departmentId&&departmentIds(a).includes(v.departmentId),'Department access denied',403);
 const row=await tx(async t=>{
 const branch=await t.branch.findFirst({where:{id:v.branchId,active:true,kind:{not:'LEGACY'}}});check(branch,'Choose an active classified branch',400);
 if(v.departmentId){check(branch.kind==='OFFICE','Only office locations can have a department',400);check(await t.department.findFirst({where:{id:v.departmentId,branchId:v.branchId,active:true}}),'Invalid department',400);}
 const l=await t.inventoryLocation.create({data:v});await audit(t,a,'LOCATION_CREATED',{locationId:l.id,branchId:v.branchId,departmentId:v.departmentId,name:v.name});return l;});
 res.status(201).json({id:row.id});
}));
router.post('/stock',run(async(req,res)=>{
 const a=principal(res);const v=z.object({locationId:id,name,category:z.enum(stockCategories),unit:measurementUnit,minimum:qty}).strict().parse(req.body);
 const row=await tx(async t=>{const l=await t.inventoryLocation.findFirst({where:{id:v.locationId,...activeScope(a)}});check(l,'Location unavailable or outside your scope',404);const s=await t.inventoryStock.create({data:v});await audit(t,a,'STOCK_CREATED',{stockId:s.id,locationId:l.id,name:s.name,category:s.category,unit:s.unit,minimum:s.minimum});return s;});
 res.status(201).json({id:row.id});
}));
router.post('/stock/:id/minimum',run(async(req,res)=>{
 const a=principal(res);const stockId=id.parse(req.params.id);const v=z.object({minimum:qty,expectedUnit:name}).strict().parse(req.body);
 await tx(async t=>{const s=await load(t,a,stockId);check(s.unit===v.expectedUnit,'Unit changed since review; reload and retry');if(s.minimum===v.minimum)return;await t.inventoryStock.update({where:{id:s.id},data:{minimum:v.minimum}});await audit(t,a,'MINIMUM_CHANGED',{stockId:s.id,before:s.minimum,after:v.minimum});});
 res.json({ok:true});
}));
router.post('/stock/:id/unit',run(async(req,res)=>{
 const a=principal(res);const stockId=id.parse(req.params.id);const v=z.object({unit:measurementUnit,expectedUnit:name,reason}).strict().parse(req.body);
 await tx(async t=>{const s=await load(t,a,stockId);check(s.unit===v.expectedUnit,'Unit changed since review; reload and retry');check(s.unit!==v.unit,'Choose a different unit',400);
 check((s._count.movements===0&&s.onHand===0)||equivalentInventoryUnit(s.unit,v.unit),'Used stock cannot change its measurement meaning. Register a new stock record and reconcile quantities through an authorized operation.',409);
 const changed=await t.inventoryStock.updateMany({where:{id:s.id,unit:s.unit},data:{unit:v.unit}});check(changed.count===1,'Unit changed; reload and retry');
 await audit(t,a,'UNIT_CORRECTED',{stockId:s.id,before:s.unit,after:v.unit,onHand:s.onHand,minimum:s.minimum,reason:v.reason});});
 res.json({ok:true});
}));
router.post('/stock/:id/movements',run(async(req,res)=>{
 const a=principal(res);const stockId=id.parse(req.params.id);
 const v=z.object({action:z.enum(['RECEIVE','ISSUE','CORRECT']),quantity:qty,expectedOnHand:qty,expectedUnit:name,reason,recipientId:id.nullable().default(null)}).strict().parse(req.body);
 check(v.action==='CORRECT'||v.quantity>0,'Enter a positive quantity',400);check(v.action==='ISSUE'?!!v.recipientId:!v.recipientId,'Recipient is required only for issues',400);
 const result=await tx(async t=>{
 const s=await load(t,a,stockId);const before=s.onHand;check(before===v.expectedOnHand&&s.unit===v.expectedUnit,'Stock or unit changed since review; reload and retry');
 const after=v.action==='CORRECT'?v.quantity:v.action==='ISSUE'?before-v.quantity:before+v.quantity;
 check(after>=0&&after<=1000000000,'Insufficient stock or quantity limit exceeded');check(after!==before,'No change in stock',400);
 const recipient=v.recipientId?await t.user.findFirst({where:{id:v.recipientId,active:true,branchId:s.location.branchId,...(s.location.departmentId?{departmentId:s.location.departmentId}:{})},select:{id:true,fullName:true}}):null;
 check(v.action!=='ISSUE'||recipient,'Recipient must be an active member of the stock location scope',400);
 const updated=await t.inventoryStock.updateMany({where:{id:s.id,onHand:before,unit:s.unit},data:{onHand:after}});check(updated.count===1,'Stock changed; reload and retry');
 const movement=await t.inventoryMovement.create({data:{stockId:s.id,action:v.action,quantity:after-before,unit:s.unit,before,after,actorId:a.userId,actorName:a.fullName,recipientId:recipient?.id??null,recipientName:recipient?.fullName??null,reason:v.reason}});
 await audit(t,a,v.action,{stockId:s.id,movementId:movement.id,before,after,unit:s.unit,recipientId:recipient?.id??null,reason:v.reason});return {onHand:after};});
 res.status(201).json(result);
}));
// A return is a new factual movement, not a rewrite of its original issue.
router.get('/stock/:id/returnable-issues',run(async(req,res)=>{
 const a=principal(res);const stockId=id.parse(req.params.id);
 const result=await tx(async t=>{
  const stock=await load(t,a,stockId);
  const issues=await t.inventoryMovement.findMany({where:{stockId,action:'ISSUE'},include:{returns:{select:{quantity:true}}},orderBy:[{createdAt:'desc'},{id:'desc'}]});
  const eligible=issues.map(issue=>({id:issue.id,date:issue.createdAt.toISOString(),recipient:issue.recipientName,unit:issue.unit,issued:-issue.quantity,remaining:-issue.quantity-issue.returns.reduce((sum,r)=>sum+r.quantity,0)})).filter(issue=>issue.remaining>0&&equivalentInventoryUnit(issue.unit,stock.unit));
  return {issues:eligible.slice(0,200),limited:eligible.length>200};
 });res.json(result);
}));
router.post('/stock/:id/returns',run(async(req,res)=>{
 const a=principal(res);const stockId=id.parse(req.params.id);
 const v=z.object({originalIssueId:id,quantity:qty.min(1),expectedOnHand:qty,expectedUnit:name,reason,usable:z.literal(true)}).strict().parse(req.body);
 const result=await tx(async t=>{
  const s=await load(t,a,stockId);
  check(s.onHand===v.expectedOnHand&&s.unit===v.expectedUnit,'Stock or unit changed since review; reload and retry');
  const issue=await t.inventoryMovement.findFirst({where:{id:v.originalIssueId,stockId,action:'ISSUE'},include:{returns:{select:{quantity:true}}}});
  check(issue,'Choose the original issue for this stock record',400);
  check(equivalentInventoryUnit(issue.unit,s.unit),'The original issue uses a different measurement meaning; reconcile manually');
  const remaining=-issue.quantity-issue.returns.reduce((sum,r)=>sum+r.quantity,0);
  check(v.quantity<=remaining,'Return exceeds the outstanding issued quantity');
  const after=s.onHand+v.quantity;check(after<=1000000000,'Stock quantity limit exceeded');
  const changed=await t.inventoryStock.updateMany({where:{id:s.id,onHand:s.onHand,unit:s.unit},data:{onHand:after}});
  check(changed.count===1,'Stock changed; reload and retry');
  const movement=await t.inventoryMovement.create({data:{stockId,originalIssueId:issue.id,action:'RETURN',quantity:v.quantity,before:s.onHand,after,unit:s.unit,actorId:a.userId,actorName:a.fullName,recipientId:issue.recipientId,recipientName:issue.recipientName,reason:v.reason}});
  await audit(t,a,'RETURN',{stockId,movementId:movement.id,originalIssueId:issue.id,quantity:v.quantity,before:s.onHand,after,unit:s.unit,reason:v.reason});
  return {onHand:after,remaining:remaining-v.quantity};
 });res.status(201).json(result);
}));
function cell(v:unknown){let s=String(v??'');if(typeof v==='string'&&/^[\s]*[=+\-@\t\r\n]/.test(s))s="'"+s;return '"'+s.replace(/"/g,'""')+'"';}
router.post('/export',run(async(req,res)=>{
 const a=principal(res);check(a.permissions.includes('reports.export'),'Export permission required',403);
 const v=z.object({type:z.enum(['stock','history']),ids:z.array(id).min(1).max(1000)}).strict().parse(req.body);check(new Set(v.ids).size===v.ids.length,'Duplicate IDs',400);
 const csv=await tx(async t=>{
 let rows:unknown[][];if(v.type==='stock'){const items=await t.inventoryStock.findMany({where:{id:{in:v.ids},location:scope(a)},include:stockInclude});check(items.length===v.ids.length,'Stock records not accessible',403);rows=[['Stock ID','Name','Category','Branch','Department','Location','Current Stock','Minimum Stock','Unit'],...items.map(s=>[code(s.number),s.name,s.category,s.location.branch.name,s.location.department?.name,s.location.name,s.onHand,s.minimum,s.unit])];}
 else{const items=await t.inventoryMovement.findMany({where:{id:{in:v.ids},stock:{location:scope(a)}},include:movementInclude});check(items.length===v.ids.length,'Movement records not accessible',403);rows=[['Date','Action','Stock ID','Name','Branch','Department','Location','Actor','Recipient','Reason','Delta','Before','After','Unit','Original Issue ID'],...items.map(m=>{const x=movementView(m);return [x.date,x.action,x.code,x.item,x.branch,x.department,x.location,x.performer,x.recipient,x.context,x.quantity,x.before,x.after,x.unit,x.originalIssueId];})];}
 await audit(t,a,'EXPORTED',{type:v.type,count:v.ids.length});return rows.map(r=>r.map(cell).join(',')).join('\r\n');});
 res.attachment('gspace-inventory-'+v.type+'.csv').type('text/csv').send('\uFEFF'+csv);
}));
export default router;
