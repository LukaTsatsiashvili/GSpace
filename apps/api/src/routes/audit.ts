import { Prisma } from '@prisma/client';
import { Router, type RequestHandler } from 'express';
import { z } from 'zod';
import { db } from '../db.js';
import { principal, requireAuth, type AuthPrincipal } from '../security/auth.js';

const router=Router();
const wrap=(fn:RequestHandler):RequestHandler=>(req,res,next)=>{Promise.resolve(fn(req,res,next)).catch(next);};
const categorySchema=z.enum(['business','security','diagnostics']);
type Category=z.infer<typeof categorySchema>;
const filters=z.object({
  category:categorySchema, page:z.coerce.number().int().min(1).max(100000).default(1),
  limit:z.coerce.number().int().min(1).max(100).default(50),
  search:z.string().trim().max(200).optional(), module:z.string().max(100).optional(),
  actor:z.string().max(100).optional(), action:z.string().max(120).optional(),
  branch:z.string().max(100).optional(), result:z.enum(['Success','Failed']).optional(),
  severity:z.enum(['Info','Warning','Critical']).optional(),
  from:z.string().datetime({offset:true}).optional(), to:z.string().datetime({offset:true}).optional(),
  id:z.string().max(100).optional()
}).strict().refine(v=>!v.from||!v.to||Date.parse(v.from)<Date.parse(v.to),{message:'Invalid date range'});
type Filters=z.infer<typeof filters>;
const admin=(a:AuthPrincipal)=>a.roleKey==='SYSTEM_ADMIN';
const global=(a:AuthPrincipal)=>['SYSTEM_ADMIN','COMPANY_ADMIN','AUDITOR'].includes(a.roleKey);
// Historical events do not consistently contain branch scope. Fail closed for
// all scoped/custom roles instead of inferring historic scope from current users.
const allowed=(a:AuthPrincipal,c:Category)=>global(a)&&(c==='business'?a.permissions.includes('audit.view'):c==='security'?(admin(a)||a.roleKey==='AUDITOR')&&a.permissions.includes('security.view'):admin(a)&&a.permissions.includes('security.view'));
const canExport=(a:AuthPrincipal)=>global(a)&&a.permissions.includes('audit.export');
router.use(requireAuth,(_req,res,next)=>{
  res.setHeader('Cache-Control','private, no-store');
  if(!global(principal(res))){res.status(403).json({error:{message:'Audit access denied'}});return;}
  next();
});
function deny(res:Parameters<RequestHandler>[1]){res.status(403).json({error:{message:'Audit access denied'}});}
function conditions(f:Filters):Prisma.Sql{
  const p:Prisma.Sql[]=[];
  const d=f.category==='diagnostics';
  if(!d)p.push(Prisma.sql`"category"=${f.category}`);
  if(f.id)p.push(Prisma.sql`"id"=${f.id}`);
  if(f.from)p.push(Prisma.sql`"createdAt">=${new Date(f.from)}`);
  if(f.to)p.push(Prisma.sql`"createdAt"<${new Date(f.to)}`);
  if(f.severity)p.push(d?Prisma.sql`"severity"=${f.severity}`:f.severity==='Critical'?Prisma.sql`FALSE`:Prisma.sql`"success"=${f.severity==='Info'}`);
  if(!d){
    if(f.module)p.push(Prisma.sql`"module"=${f.module}`);
    if(f.actor)p.push(Prisma.sql`"actorUserId"=${f.actor}`);
    if(f.action)p.push(Prisma.sql`"action"=${f.action}`);
    if(f.branch)p.push(Prisma.sql`"branchId"=${f.branch}`);
    if(f.result)p.push(Prisma.sql`"success"=${f.result==='Success'}`);
  }
  if(f.search){
    const q=f.search.toLowerCase();
    // Search only projected safe metadata, never arbitrary details/subject hashes.
    p.push(d?Prisma.sql`position(${q} in lower(concat_ws(' ',"id","requestId","service","operation","errorCode")))>0`:
      Prisma.sql`position(${q} in lower(concat_ws(' ',"id","actorName","targetName","module","action","entityCode","entityId")))>0`);
  }
  return p.length?Prisma.sql`WHERE ${Prisma.join(p,' AND ')}`:Prisma.empty;
}
const source=(c:Category)=>c==='diagnostics'?Prisma.sql`"DiagnosticEvent"`:Prisma.sql`"AuditRead"`;
type EventRow={id:string;createdAt:Date;action:string;success:boolean;actorUserId:string|null;targetUserId:string|null;category:string;module:string;actorName:string|null;targetName:string|null;entityCode:string|null;entityId:string|null;branchId:string|null;branchName:string|null};
type DiagnosticRow={id:string;createdAt:Date;requestId:string;service:string;operation:string;errorCode:string;severity:string;statusCode:number;durationMs:number};
const auditColumns=Prisma.sql`"id","createdAt","action","success","actorUserId","targetUserId","category","module","actorName","targetName","entityCode","entityId","branchId",
  (SELECT b."name" FROM "Branch" b WHERE b."id"="AuditRead"."branchId") AS "branchName"`;
const diagnosticColumns=Prisma.sql`"id","createdAt","requestId","service","operation","errorCode","severity","statusCode","durationMs"`;
function mapEvent(r:EventRow){return {id:r.id,timestamp:r.createdAt,category:r.category,module:r.module,action:r.action,
  actor:r.actorName??(r.actorUserId?'Unknown user':'Unknown / system'),actorId:r.actorUserId,target:r.targetName,
  entity:r.entityCode??r.targetName??r.entityId??'—',entityId:r.entityId,branch:r.branchName??r.branchId??null,
  result:r.success?'Success':'Failed',severity:r.success?'Info':'Warning',requestId:null,ip:null};}
function mapDiagnostic(r:DiagnosticRow){return {id:r.id,timestamp:r.createdAt,requestId:r.requestId,service:r.service,operation:r.operation,
  errorCode:r.errorCode,severity:r.severity,statusCode:r.statusCode,durationMs:r.durationMs};}
async function list(f:Filters,take:number,offset=0){
  const where=conditions(f), table=source(f.category);
  const [rows,total]=await db.$transaction(async t=>{
    const count=await t.$queryRaw<{count:bigint}[]>(Prisma.sql`SELECT count(*) AS count FROM ${table} ${where}`);
    const order=Prisma.sql`ORDER BY "createdAt" DESC,"id" DESC LIMIT ${take} OFFSET ${offset}`;
    if(f.category==='diagnostics'){
      const data=await t.$queryRaw<DiagnosticRow[]>(Prisma.sql`SELECT ${diagnosticColumns} FROM ${table} ${where} ${order}`);
      return [data.map(mapDiagnostic),Number(count[0].count)] as const;
    }
    const data=await t.$queryRaw<EventRow[]>(Prisma.sql`SELECT ${auditColumns} FROM ${table} ${where} ${order}`);
    return [data.map(mapEvent),Number(count[0].count)] as const;
  },{isolationLevel:Prisma.TransactionIsolationLevel.RepeatableRead});
  return {rows,total};
}
// Explicit allowlist only. Never expose arbitrary strings, nested payloads,
// comments, password/token data, document bytes, financial values or hashes.
const safeKeys=new Set(['status','condition','active','branchId','departmentId','roleId','ownerId','unit','minimum','total','billing','autoRenew','category','resourceType','version','step','advanced','completed','count','quantity','assignmentCount','itemCount']);
const safeTextKeys=new Set(['status','condition','branchId','departmentId','roleId','ownerId','unit','billing','category','resourceType']);
function safeSnapshot(value:unknown):Record<string,string|number|boolean|null>{
  if(!value||typeof value!=='object'||Array.isArray(value))return {};
  return Object.fromEntries(Object.entries(value).filter(([k,v])=>safeKeys.has(k)&&(v===null||typeof v==='boolean'||typeof v==='number'||typeof v==='string'&&safeTextKeys.has(k)&&v.length<=150)));
}
function snapshot(value:unknown,module:string,action:string){
  if(module==='Administration'&&action==='ADMIN_SETTINGS_UPDATED'&&value&&typeof value==='object'&&!Array.isArray(value)){
    const allowed=new Set(['companyName','defaultCurrency','defaultCondition','licenseReminderDays','maintenanceReminderDays','sessionHours','passwordMinimum','resourceDocumentMiB']);
    return Object.fromEntries(Object.entries(value).filter(([k,v])=>allowed.has(k)&&(typeof v==='number'||typeof v==='string'&&v.length<=120)));
  }
  if(module==='Inventory'&&(typeof value==='number'||typeof value==='string'&&action==='INVENTORY_UNIT_CORRECTED'&&value.length<=100))return {value};
  return safeSnapshot(value);
}
async function summaries(c:Category){
  const data=await db.$queryRaw<{count:bigint;oldest:Date|null;newest:Date|null}[]>(Prisma.sql`SELECT count(*) AS count,min("createdAt") AS oldest,max("createdAt") AS newest FROM ${source(c)} ${conditions({category:c,page:1,limit:50})}`);
  return {...data[0],count:Number(data[0].count),category:c};
}
router.get('/capabilities',wrap(async(_req,res)=>{
  const a=principal(res),categories=(['business','security','diagnostics'] as const).filter(c=>allowed(a,c));
  if(!categories.length){deny(res);return;}
  res.json({categories,system:admin(a)&&a.permissions.includes('security.view'),canExport:canExport(a)});
}));
router.get('/summary',wrap(async(_req,res)=>{
  const a=principal(res),from=new Date(Date.now()-86400000).toISOString();
  const count=async(c:Category,extra:Partial<Filters>={})=>{
    if(!allowed(a,c))return null;
    const rows=await db.$queryRaw<{n:bigint}[]>(Prisma.sql`SELECT count(*) AS n FROM ${source(c)} ${conditions({category:c,page:1,limit:50,from,...extra})}`);
    return Number(rows[0].n);
  };
  const [business,security,failed,critical]=await Promise.all([count('business'),count('security'),count('security',{result:'Failed'}),count('diagnostics',{severity:'Critical'})]);
  if(business===null&&security===null&&critical===null){deny(res);return;}
  res.json({business,security,failed,critical});
}));
router.get('/options',wrap(async(req,res)=>{
  const c=z.enum(['business','security']).parse(req.query.category);
  if(!allowed(principal(res),c)){deny(res);return;}
  const [actions,modules,actors,branches]=await Promise.all([
    db.$queryRaw<{action:string}[]>(Prisma.sql`SELECT DISTINCT "action" FROM "AuditRead" WHERE "category"=${c} ORDER BY "action"`),
    db.$queryRaw<{module:string}[]>(Prisma.sql`SELECT DISTINCT "module" FROM "AuditRead" WHERE "category"=${c} ORDER BY "module"`),
    db.$queryRaw<{id:string;name:string|null}[]>(Prisma.sql`SELECT DISTINCT "actorUserId" AS id,"actorName" AS name FROM "AuditRead" WHERE "category"=${c} AND "actorUserId" IS NOT NULL ORDER BY name,id`),
    db.$queryRaw<{id:string;name:string|null}[]>(Prisma.sql`SELECT DISTINCT "branchId" AS id,(SELECT b."name" FROM "Branch" b WHERE b."id"="AuditRead"."branchId") AS name FROM "AuditRead" WHERE "category"=${c} AND "branchId" IS NOT NULL ORDER BY name,id`)
  ]);
  // A renamed actor can have multiple historical names; retain one filter ID.
  const unique=(rows:{id:string;name:string|null}[])=>Array.from(new Map(rows.map(r=>[r.id,r])).values());
  res.json({actions:actions.map(x=>x.action),modules:modules.map(x=>x.module),actors:unique(actors),branches:unique(branches)});
}));
router.get('/events',wrap(async(req,res)=>{
  const f=filters.parse(req.query);
  if(!allowed(principal(res),f.category)){deny(res);return;}
  res.json(await list(f,f.limit,(f.page-1)*f.limit));
}));
router.get('/events/:id',wrap(async(req,res)=>{
  const category=categorySchema.parse(req.query.category), id=z.string().max(100).parse(req.params.id);
  if(!allowed(principal(res),category)){deny(res);return;}
  const result=await list({category,id,page:1,limit:1},1);
  if(!result.rows.length){res.status(404).json({error:{message:'Event not found'}});return;}
  if(category==='diagnostics'){res.json({event:result.rows[0]});return;}
  const [r]=await db.$queryRaw<{module:string;action:string;beforeData:unknown;afterData:unknown;payload:unknown}[]>(Prisma.sql`SELECT "module","action","beforeData","afterData","payload" FROM "AuditRead" WHERE "id"=${id} AND "category"=${category}`);
  if(!r){res.status(404).json({error:{message:'Event not found'}});return;}
  res.json({event:result.rows[0],before:snapshot(r.beforeData,r.module,r.action),after:snapshot(r.afterData,r.module,r.action),context:safeSnapshot(r.payload)});
}));
const cell=(value:unknown)=>{let s=String(value??'');if(/^[\s]*[=+\-@]|^[\t\r\n]/.test(s))s="'"+s;return '"'+s.replace(/"/g,'""')+'"';};
router.post('/export',wrap(async(req,res)=>{
  const f=filters.parse(req.body),a=principal(res);
  if(!allowed(a,f.category)||!canExport(a)){deny(res);return;}
  const {rows,total}=await list(f,1001);
  if(total>1000){res.status(400).json({error:{message:'Narrow your filters to 1000 events or fewer before exporting'}});return;}
  if(!rows.length){res.status(400).json({error:{message:'No matching events to export'}});return;}
  const values=rows.map(r=>'statusCode' in r?[r.id,r.timestamp.toISOString(),r.service,r.operation,r.errorCode,r.severity,r.statusCode,r.durationMs,r.requestId]:
    [r.id,r.timestamp.toISOString(),r.actor,r.module,r.action,r.entity,r.entityId,r.branch,r.result,r.severity]);
  const header=f.category==='diagnostics'?['ID','Timestamp UTC','Service','Operation','Code','Severity','HTTP status','Duration ms','Request ID']:
    ['ID','Timestamp UTC','Actor','Module','Action','Entity','Entity ID','Recorded branch (current label)','Result','Severity'];
  await db.securityAuditEvent.create({data:{action:'AUDIT_EXPORTED',success:true,actorUserId:a.userId,details:JSON.stringify({category:f.category,count:rows.length,filters:{from:f.from??null,to:f.to??null,result:f.result??null,severity:f.severity??null,eventIdFiltered:!!f.id,searchApplied:!!f.search,moduleFiltered:!!f.module,actionFiltered:!!f.action,actorFiltered:!!f.actor,branchFiltered:!!f.branch}})}});
  res.attachment('gspace-audit-'+f.category+'.csv').type('text/csv').send('\uFEFF'+[header,...values].map(row=>row.map(cell).join(',')).join('\r\n'));
}));
router.get('/health',wrap(async(_req,res)=>{
  if(!allowed(principal(res),'diagnostics')){deny(res);return;}
  const start=performance.now();let database=false,latencyMs:number|null=null;
  try{await db.$queryRaw`SELECT 1`;database=true;latencyMs=Math.round(performance.now()-start);}catch{/* report degraded without error details */}
  res.json({api:true,database,latencyMs,uptimeSeconds:Math.floor(process.uptime()),checkedAt:new Date(),storage:'Documents are stored in PostgreSQL; independent storage checks are not configured.'});
}));
router.get('/retention',wrap(async(_req,res)=>{
  if(!allowed(principal(res),'diagnostics')){deny(res);return;}
  const categories=(['business','security','diagnostics'] as const).filter(c=>allowed(principal(res),c));
  const records=await Promise.all(categories.map(summaries));
  const [sizes]=await db.$queryRaw<{audit:bigint;diagnostics:bigint}[]>`SELECT pg_total_relation_size('"SecurityAuditEvent"') AS audit,pg_total_relation_size('"DiagnosticEvent"') AS diagnostics`;
  res.json({records,auditBytes:Number(sizes.audit),diagnosticBytes:Number(sizes.diagnostics),automaticDeletion:false});
}));
export default router;
