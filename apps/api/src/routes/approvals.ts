import { serializableWithRetry as serializable } from '../services/transactions.js';
import { Prisma, ApprovalRequestStatus, ApprovalReviewStatus, ApprovalFulfillmentType } from '@prisma/client';
import { Router, type NextFunction, type Request, type Response } from 'express';
import { z } from 'zod';
import { db } from '../db.js';
import { initialFulfillmentStatus } from '../services/approval-fulfillment.js';
import { canAccessBranch } from '../security/access-policy.js';
import { canLoginUser, effectivePermissions, leadAccessInclude } from '../security/organization-policy.js';
import { principal, requireAuth, type AuthPrincipal } from '../security/auth.js';

const router = Router();
const run = (fn: (req: Request, res: Response) => Promise<void>) =>
  (req: Request, res: Response, next: NextFunction) => { fn(req, res).catch(next); };
const fail = (res: Response, status: number, code: string, message: string) =>
  res.status(status).json({ error: { code, message } });
const uuid = z.string().uuid();
const field = z.object({
  key: z.string().regex(/^[a-z][a-z0-9_]{0,39}$/),
  label: z.string().trim().min(2).max(100),
  type: z.enum(['text', 'number', 'date', 'select', 'multi_select','image']),
  required: z.boolean().default(false),
  options: z.array(z.string().trim().min(1).max(100)).min(1).max(40).optional()
}).strict().superRefine((value, ctx) => {
  if ((value.type === 'select' || value.type === 'multi_select') !== !!value.options) {
    ctx.addIssue({ code: 'custom', message: 'Only selection fields require options' });
  }
  if (value.options && new Set(value.options.map(x => x.toLowerCase())).size !== value.options.length) {
    ctx.addIssue({ code: 'custom', message: 'Selection options must be unique' });
  }
});
const target = z.object({ kind: z.enum(['USER', 'ROLE']), id: uuid }).strict();
const step = z.object({
  mode: z.enum(['ANY', 'ALL']),
  targets: z.array(target).min(1).max(12)
}).strict();
const configuration = z.object({
  code: z.string().regex(/^[A-Z][A-Z0-9_]{1,31}$/),
  name: z.string().trim().min(2).max(120),
  description: z.string().trim().max(1000).default(''),
  active: z.boolean().default(true),
  deadlineDays: z.number().int().min(1).max(90).default(3),
  beneficiaryRequired: z.boolean().default(false),
  fulfillmentType: z.nativeEnum(ApprovalFulfillmentType).optional(),
  manualTarget: target.nullable().optional(),
  partialFulfillmentAllowed:z.boolean().optional(),
  fields: z.array(field).max(20),
  steps: z.array(step).min(1).max(10)
}).strict().superRefine((data, ctx) => {
  if (new Set(data.fields.map(x => x.key)).size !== data.fields.length)
    ctx.addIssue({ code: 'custom', message: 'Duplicate field key' });
  for (const s of data.steps) if (new Set(s.targets.map(t => t.kind + ':' + t.id)).size !== s.targets.length)
    ctx.addIssue({ code: 'custom', message: 'Duplicate approver target' });
});
const dynamicValues = z.record(z.union([z.string().max(2000), z.array(z.string().max(100)).max(40)]))
  .refine(value => Object.keys(value).length <= 20);
const imageInput = z.union([
 z.object({fieldKey:z.string().max(40),existingId:uuid}).strict(),
 z.object({fieldKey:z.string().max(40),filename:z.string().trim().min(1).max(180),mimeType:z.enum(['image/jpeg','image/png','image/webp']),base64:z.string().max(2796204)}).strict()
]);
const imagesInput=z.array(imageInput).max(8);
type ImageInput=z.infer<typeof imageInput>;
const requestItemInput=z.object({categoryId:uuid,quantity:z.number().int().min(1).max(1000),specification:z.string().trim().max(1000).default('')}).strict();
const requestItemsInput=z.array(requestItemInput).max(20);
type RequestItemInput=z.infer<typeof requestItemInput>;
const submit = z.object({
  typeId: uuid,
  branchId: uuid,
  beneficiaryId: uuid.nullable().default(null),
  title: z.string().trim().min(3).max(180),
  reason: z.string().trim().min(3).max(3000),
  amount: z.number().finite().min(0).max(999999999).nullable().default(null),
  values: dynamicValues.default({}), images:imagesInput.default([]),items:requestItemsInput.default([])
}).strict();
const resubmit = z.object({ reason: z.string().trim().min(3).max(3000), values: dynamicValues,
  beneficiaryId: uuid.nullable().optional(),images:imagesInput.optional(),items:requestItemsInput.optional() }).strict();
const decide = z.object({
  decision: z.enum(['APPROVED', 'REJECTED', 'CHANGES_REQUESTED']),
  comment: z.string().trim().max(2000).default('')
}).strict().refine(x => x.decision === 'APPROVED' || x.comment.length > 0,
  'A reason is required for rejection or changes requested');
const exportInput = z.object({ requestIds: z.array(uuid).min(1).max(200) }).strict();
type Field = z.infer<typeof field>;
type Step = z.infer<typeof step>;
type Actor = AuthPrincipal;
const central = (actor: Actor) => ['SYSTEM_ADMIN', 'COMPANY_ADMIN'].includes(actor.roleKey);
const canConfigure = (actor: Actor) => central(actor) && actor.permissions.includes('approvals.configure');
const excludedReviewRoles = ['BRANCH_MANAGER', 'EMPLOYEE','DEPARTMENT_LEAD'];
const canReview = (actor: Actor) =>
  !excludedReviewRoles.includes(actor.roleKey) && actor.permissions.includes('approvals.review');
const canRequest = (actor: Actor) =>
  actor.roleKey !== 'EMPLOYEE' && actor.permissions.includes('approvals.request');
const canFulfill = (actor:Actor) => central(actor)&&actor.permissions.includes('approvals.fulfill');
const manualScope = (actor:Actor):Prisma.ApprovalRequestWhereInput => ({version:{fulfillmentType:'MANUAL_FULFILLMENT',OR:[{manualTargetKind:'USER',manualTargetId:actor.userId},{manualTargetKind:'ROLE',manualTargetId:actor.roleId}]}});
const canUse = (actor: Actor) =>
  ['approvals.request', 'approvals.review', 'approvals.configure', 'approvals.fulfill', 'audit.view'].some(p => actor.permissions.includes(p));
const scoped = (actor: Actor, branchId: string) => canAccessBranch(actor.roleKey, actor.branchId, branchId);
function error(res: Response, e: unknown) {
  if (e instanceof Error && /^INVALID_APPROVERS_STEP_\d+$/.test(e.message)) {
    fail(res, 400, 'INVALID_APPROVERS', 'No eligible back-office reviewer for approval level ' +
      e.message.split('_').pop() + '. Choose an active reviewer with approval permission, outside the requesting manager role.');
    return true;
  }
  if (e instanceof Error && [
    'WORKFLOW_INVALID', 'INVALID_FIELDS', 'INVALID_APPROVERS', 'BRANCH_INACTIVE',
    'TYPE_INACTIVE', 'INVALID_ROLE', 'INVALID_STATE', 'REVIEW_NOT_ASSIGNED',
    'INVALID_BENEFICIARY', 'BENEFICIARY_REQUIRED','FULFILLMENT_TARGET_INVALID','FULFILLMENT_FORBIDDEN','FULFILLMENT_SCOPE_CHANGED','INVALID_REQUEST_ITEMS','INVALID_PARTIAL_POLICY','INVALID_IMAGE','IMAGE_REQUIRED','IMAGE_LIMIT'
  ].includes(e.message)) {
    const status = ['INVALID_STATE','FULFILLMENT_SCOPE_CHANGED'].includes(e.message) ? 409 :
      ['REVIEW_NOT_ASSIGNED','FULFILLMENT_FORBIDDEN'].includes(e.message) ? 403 : 400;
    fail(res,status,e.message,({INVALID_IMAGE:'Upload valid JPEG, PNG or WebP images',IMAGE_REQUIRED:'At least one image is required for each required image field',IMAGE_LIMIT:'Maximum 4 images per field, 8 per request, 2 MB each and 6 MB total'} as Record<string,string>)[e.message]??e.message.replace(/_/g,' ').toLowerCase());
    return true;
  }
  if (e instanceof Prisma.PrismaClientKnownRequestError &&
      ['P2034', 'P2002', 'P2003'].includes(e.code)) {
    fail(res, 409, 'CONFLICT', 'The request or configuration changed. Refresh and retry.');
    return true;
  }
  return false;
}
const fulfillerInclude={role:{include:{grants:{include:{permission:true}}}},branch:true,ledDepartments:leadAccessInclude,credential:{select:{loginDisabled:true,mustChangePassword:true}}} satisfies Prisma.UserInclude;
type Fulfiller=Prisma.UserGetPayload<{include:typeof fulfillerInclude}>;
const eligibleFulfiller=(u:Fulfiller)=>['SYSTEM_ADMIN','COMPANY_ADMIN'].includes(u.role.key)&&canLoginUser(u)&&!!u.credential&&!u.credential.loginDisabled&&!u.credential.mustChangePassword&&effectivePermissions(u,u.role.grants.map(g=>g.permission.key)).includes('approvals.fulfill');
async function manualTargetFields(tx:Prisma.TransactionClient,type:ApprovalFulfillmentType,choice:z.infer<typeof target>|null|undefined){
  if(type!=='MANUAL_FULFILLMENT'){if(choice)throw Error('FULFILLMENT_TARGET_INVALID');return {manualTargetKind:null,manualTargetId:null};}
  if(!choice)throw Error('FULFILLMENT_TARGET_INVALID');
  const candidates=await tx.user.findMany({where:choice.kind==='USER'?{id:choice.id}:{roleId:choice.id},include:fulfillerInclude});
  if(!candidates.some(eligibleFulfiller))throw Error('FULFILLMENT_TARGET_INVALID');
  return {manualTargetKind:choice.kind,manualTargetId:choice.id};
}
function itemPolicy(type:ApprovalFulfillmentType,partial:boolean|undefined){
  const structuredItemsRequired=type==='RESOURCE_ASSIGNMENT';
  if(partial&&!structuredItemsRequired)throw Error('INVALID_PARTIAL_POLICY');
  return {structuredItemsRequired,partialFulfillmentAllowed:structuredItemsRequired&&!!partial};
}
async function prepareItems(tx:Prisma.TransactionClient,required:boolean,items:RequestItemInput[],revision:number){
  if(!required){if(items.length)throw Error('INVALID_REQUEST_ITEMS');return [];}
  if(!items.length||items.reduce((n,item)=>n+item.quantity,0)>1000)throw Error('INVALID_REQUEST_ITEMS');
  const keys=[...new Set(items.map(item=>item.categoryId))];
  const categories=await tx.resourceCategory.findMany({where:{id:{in:keys},active:true},select:{id:true,name:true}});
  if(categories.length!==keys.length)throw Error('INVALID_REQUEST_ITEMS');
  const names=new Map(categories.map(c=>[c.id,c.name]));
  return items.map((item,position)=>({revision,position,categoryId:item.categoryId,categoryName:names.get(item.categoryId)!,requestedQuantity:item.quantity,specification:item.specification}));
}
function configFields(json: Prisma.JsonValue): Field[] { return z.array(field).parse(json); }
function configSteps(json: Prisma.JsonValue): Step[] { return z.array(step).parse(json); }
function validateValues(fields: Field[], values: Record<string, string | string[]>) {
  const keys = new Set(fields.map(f => f.key));
  if (Object.keys(values).some(key => !keys.has(key))) throw Error('INVALID_FIELDS');
  for (const f of fields) {
    const value = values[f.key];
    if(f.type==='image'){if(value!==undefined)throw Error('INVALID_FIELDS');continue;}
    const empty = value === undefined || value === '' || (Array.isArray(value) && !value.length);
    if (f.required && empty) throw Error('INVALID_FIELDS');
    if (empty) continue;
    if (f.type === 'multi_select') {
      if (!Array.isArray(value) || new Set(value).size !== value.length || value.some(v => !f.options?.includes(v))) throw Error('INVALID_FIELDS');
    } else {
      if (typeof value !== 'string') throw Error('INVALID_FIELDS');
      if (f.type === 'select' && !f.options?.includes(value)) throw Error('INVALID_FIELDS');
      if (f.type === 'number' && (!value.trim() || !Number.isFinite(Number(value)))) throw Error('INVALID_FIELDS');
      if (f.type === 'date' && (!/^\d{4}-\d{2}-\d{2}$/.test(value) ||
          Number.isNaN(Date.parse(value)) || new Date(value).toISOString().slice(0, 10) !== value)) throw Error('INVALID_FIELDS');
    }
  }
}
// Binary files never enter dynamic JSON, list payloads or audit details.
async function saveImages(tx:Prisma.TransactionClient,requestId:string,fields:Field[],submitted:ImageInput[]|undefined){
 const previous=await tx.approvalImage.findMany({where:{requestId,active:true},select:{id:true,fieldKey:true,byteSize:true}});
 const input:ImageInput[]=submitted??previous.map(p=>({fieldKey:p.fieldKey,existingId:p.id}));
 const byField=new Map<string,number>();const keep=new Set<string>();let bytes=0;
 const inserts:Prisma.ApprovalImageCreateManyInput[]=[];
 for(const item of input){
  if(!fields.some(f=>f.key===item.fieldKey&&f.type==='image'))throw Error('INVALID_IMAGE');
  byField.set(item.fieldKey,(byField.get(item.fieldKey)??0)+1);
  if((byField.get(item.fieldKey)??0)>4)throw Error('IMAGE_LIMIT');
  if('existingId' in item){
   const old=previous.find(p=>p.id===item.existingId&&p.fieldKey===item.fieldKey);
   if(!old||keep.has(old.id))throw Error('INVALID_IMAGE');
   keep.add(old.id);bytes+=old.byteSize;continue;
  }
  if(!/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(item.base64)||/[\x00-\x1f/\\]/.test(item.filename))throw Error('INVALID_IMAGE');
  const b=Buffer.from(item.base64,'base64');
  if(b.length>2*1024*1024)throw Error('IMAGE_LIMIT');
  const valid=item.mimeType==='image/jpeg'?b.length>4&&b[0]===255&&b[1]===216&&b[2]===255&&b[b.length-2]===255&&b[b.length-1]===217:
    item.mimeType==='image/png'?b.length>24&&b.subarray(0,8).equals(Buffer.from('89504e470d0a1a0a','hex'))&&b.toString('ascii',12,16)==='IHDR':
    b.length>16&&b.toString('ascii',0,4)==='RIFF'&&b.toString('ascii',8,12)==='WEBP';
  if(!valid)throw Error('INVALID_IMAGE');
  bytes+=b.length;inserts.push({requestId,fieldKey:item.fieldKey,filename:item.filename,mimeType:item.mimeType,byteSize:b.length,content:Uint8Array.from(b)});
 }
 if(input.length>8||bytes>6*1024*1024)throw Error('IMAGE_LIMIT');
 if(fields.some(f=>f.type==='image'&&f.required&&!byField.get(f.key)))throw Error('IMAGE_REQUIRED');
 await tx.approvalImage.updateMany({where:{requestId,active:true,id:{notIn:[...keep]}},data:{active:false}});
 if(inserts.length)await tx.approvalImage.createMany({data:inserts});
 return tx.approvalImage.findMany({where:{requestId,active:true},select:{id:true,fieldKey:true,filename:true}});
}
async function validateTargets(tx: Prisma.TransactionClient, steps: Step[]) {
  const userIds = [...new Set(steps.flatMap(s => s.targets.filter(t => t.kind === 'USER').map(t => t.id)))];
  const roleIds = [...new Set(steps.flatMap(s => s.targets.filter(t => t.kind === 'ROLE').map(t => t.id)))];
  if (userIds.length && await tx.user.count({ where: { id: { in: userIds }, active: true,
    role: { active: true, key: { notIn: excludedReviewRoles }, grants: { some: { permission: { key: 'approvals.review' } } } } } }) !== userIds.length)
    throw Error('INVALID_APPROVERS');
  if (roleIds.length && await tx.role.count({ where: { id: { in: roleIds }, active: true,
    key: { notIn: excludedReviewRoles }, grants: { some: { permission: { key: 'approvals.review' } } } } }) !== roleIds.length)
    throw Error('INVALID_ROLE');
}
async function reviewerIds(tx: Prisma.TransactionClient, steps: Step[], requesterId: string) {
  // Back-office approvers are independent of the requesting store's branch.
  const reviewers = await tx.user.findMany({
    where: { active: true, branch: { active: true }, role: { active: true,
      key: { notIn: excludedReviewRoles },
      grants: { some: { permission: { key: 'approvals.review' } } } } },
    select: { id: true, roleId: true }
  });
  return steps.map((step, index) => {
    const ids = [...new Set(reviewers.filter(user => user.id !== requesterId && step.targets.some(target =>
      target.kind === 'USER' ? target.id === user.id : target.id === user.roleId)).map(user => user.id))];
    if (ids.length === 0 || ids.length > 50) throw Error('INVALID_APPROVERS_STEP_' + (index + 1));
    return ids;
  });
}
async function validateBeneficiary(tx: Prisma.TransactionClient, id: string | null,
  branchId: string, required: boolean, actor:Actor) {
  if (!id) { if (required) throw Error('BENEFICIARY_REQUIRED'); return; }
  const employee = await tx.user.findUnique({ where: { id }, include: { role: true } });
  if (!employee?.active || !['EMPLOYEE','DEPARTMENT_LEAD'].includes(employee.role.key) || employee.branchId !== branchId || (actor.roleKey==='DEPARTMENT_LEAD' && !actor.leadDepartmentIds?.includes(employee.departmentId??'')))
    throw Error('INVALID_BENEFICIARY');
}
const include = {
  type: { select: { id: true, name: true, code: true } },
  version: { select: { version: true, fields: true, steps: true, deadlineDays: true, beneficiaryRequired: true, fulfillmentType:true,manualTargetKind:true,manualTargetId:true,structuredItemsRequired:true,partialFulfillmentAllowed:true } },
  branch: { select: { id: true, name: true } },
  requester: { select: { id: true, fullName: true } },
  beneficiary: { select: { id: true, fullName: true } },
  reviews: { include: { reviewer: { select: { id: true, fullName: true } } }, orderBy: [{ step: 'asc' }, { reviewer: { fullName: 'asc' } }] },
  images:{where:{active:true},select:{id:true,fieldKey:true,filename:true,mimeType:true,byteSize:true},orderBy:{createdAt:'asc'}},
  manualCompletion:true,
  items:{orderBy:[{revision:'asc'},{position:'asc'}]},
  events: { orderBy: { createdAt: 'desc' }, take: 200 }
} satisfies Prisma.ApprovalRequestInclude;
type ApprovalRow = Prisma.ApprovalRequestGetPayload<{ include: typeof include }>;
const assignedFulfiller=(actor:Actor,row:ApprovalRow)=>canFulfill(actor)&&row.version.fulfillmentType==='MANUAL_FULFILLMENT'&&((row.version.manualTargetKind==='USER'&&row.version.manualTargetId===actor.userId)||(row.version.manualTargetKind==='ROLE'&&row.version.manualTargetId===actor.roleId));
const fulfillmentStatus=(row:ApprovalRow)=>row.status==='APPROVED'&&row.version.fulfillmentType==='RESOURCE_ASSIGNMENT'&&!row.version.structuredItemsRequired?'REVIEW_REQUIRED':initialFulfillmentStatus(row.status,row.version.fulfillmentType,!!row.manualCompletion,!!row.version.manualTargetId);
function visible(actor: Actor, row: ApprovalRow) {
  return assignedFulfiller(actor,row) || row.requesterId === actor.userId || row.reviews.some(r => r.reviewerId === actor.userId) ||
    (scoped(actor, row.branchId) && (canConfigure(actor) || actor.permissions.includes('audit.view')));
}
function toJson(row: ApprovalRow, actor: Actor) {
  const steps = configSteps(row.version.steps);
  return {
    id: row.id, code: row.code, title: row.title, reason: row.reason,
    amount: row.amount?.toString() ?? null, status: row.status, approvalStatus:row.status,
    fulfillmentType:row.version.fulfillmentType, fulfillmentStatus:fulfillmentStatus(row), manualTarget:row.version.manualTargetKind&&row.version.manualTargetId?{kind:row.version.manualTargetKind,id:row.version.manualTargetId}:null,
    structuredItemsRequired:row.version.structuredItemsRequired,partialFulfillmentAllowed:row.version.partialFulfillmentAllowed,itemRevision:row.itemRevision,
    items:row.items.filter(i=>i.revision===row.itemRevision).map(i=>({id:i.id,categoryId:i.categoryId,categoryName:i.categoryName,quantity:i.requestedQuantity,specification:i.specification,approvedQuantity:row.status==='APPROVED'?i.requestedQuantity:null})),
    previousItemRevisions:row.items.filter(i=>i.revision!==row.itemRevision).map(i=>({id:i.id,revision:i.revision,categoryName:i.categoryName,quantity:i.requestedQuantity,specification:i.specification})),
    manualCompletion:row.manualCompletion?{actorName:row.manualCompletion.actorName,note:row.manualCompletion.note,completedAt:row.manualCompletion.completedAt}:null,
    canCompleteManual:assignedFulfiller(actor,row)&&row.status==='APPROVED'&&!row.manualCompletion, currentStep: row.currentStep,
    totalSteps: steps.length, steps, values: row.values, fields: row.version.fields,images:row.images,
    typeId: row.typeId, type: row.type.name, typeCode: row.type.code,
    version: row.version.version, requesterId: row.requesterId, requester: row.requester.fullName,
    beneficiaryId: row.beneficiaryId, beneficiary: row.beneficiary?.fullName ?? null,
    beneficiaryRequired: row.version.beneficiaryRequired,
    branchId: row.branchId, branch: row.branch.name, dueAt: row.dueAt, createdAt: row.createdAt,
    completedAt: row.completedAt, canCancel: row.requesterId === actor.userId && ['PENDING','CHANGES_REQUESTED'].includes(row.status),
    canResubmit: row.requesterId === actor.userId && row.status === 'CHANGES_REQUESTED',
    canReview: canReview(actor) && row.status === 'PENDING' &&
      row.requesterId !== actor.userId && row.reviews.some(r => r.reviewerId === actor.userId &&
        r.step === row.currentStep && r.status === 'PENDING'),
    reviews: row.reviews.map(r => ({ id: r.id, step: r.step, reviewerId: r.reviewerId,
      reviewer: r.reviewer.fullName, status: r.status, comment: r.comment, decidedAt: r.decidedAt })),
    events: row.events.map(e => ({ id: e.id, action: e.action, actor: e.actorName,
      comment: e.comment, at: e.createdAt, details: e.details }))
  };
}
async function audit(tx: Prisma.TransactionClient, actor: Actor, action: string,
  requestId: string | null, comment = '', details: Prisma.InputJsonValue = {}) {
  if (requestId) await tx.approvalEvent.create({ data: {
    requestId, actorId: actor.userId, actorName: actor.fullName, action, comment, details
  } });
  await tx.securityAuditEvent.create({ data: {
    action: 'APPROVAL_' + action, success: true, actorUserId: actor.userId,
    details: JSON.stringify({ requestId, comment, details })
  } });
}
const requestScope = (actor: Actor): Prisma.ApprovalRequestWhereInput => ({
  OR: [
    { requesterId: actor.userId },
    { reviews: { some: { reviewerId: actor.userId } } },
    ...(canFulfill(actor)?[manualScope(actor)]:[]),
    ...((canConfigure(actor) || actor.permissions.includes('audit.view'))
      ? [{ ...(central(actor) ? {} : { branchId: actor.branchId }) }] : [])
  ]
});
function csv(value: unknown) {
  const raw = String(value ?? '').replace(/[\r\n]+/g, ' ').trim();
  const safe = /^[\s]*[=+\-@\t]/.test(raw) ? "'" + raw : raw;
  return '"' + safe.replace(/"/g, '""') + '"';
}

router.use(requireAuth);
router.get('/lookups', run(async (_req, res) => {
  const actor = principal(res);
  if (!canUse(actor)) { fail(res, 403, 'FORBIDDEN', 'Approvals access required'); return; }
  const [branches, users, roles, employees] = await Promise.all([
    db.branch.findMany({ where: { active: true, ...(central(actor) ? {} : { id: actor.branchId }) }, select: { id: true, name: true }, orderBy: { name: 'asc' } }),
    db.user.findMany({ where: { active: true, branch: { active: true },
      role: { active: true, key: { notIn: excludedReviewRoles },
        grants: { some: { permission: { key: 'approvals.review' } } } } },
      select: { id: true, fullName: true }, orderBy: { fullName: 'asc' } }),
    db.role.findMany({ where: { active: true, key: { notIn: excludedReviewRoles },
      grants: { some: { permission: { key: 'approvals.review' } } } }, select: { id: true, name: true }, orderBy: { name: 'asc' } }),
    db.user.findMany({ where: { active: true, role: { key: {in:['EMPLOYEE','DEPARTMENT_LEAD']} },
      ...(central(actor) ? {} : { branchId: actor.branchId }),...(actor.roleKey==='DEPARTMENT_LEAD'?{departmentId:{in:actor.leadDepartmentIds??[]}}:{}) },
      select: { id: true, fullName: true, branchId: true }, orderBy: { fullName: 'asc' } })
  ]);
  const fulfillers=canConfigure(actor)?(await db.user.findMany({where:{active:true,role:{key:{in:['SYSTEM_ADMIN','COMPANY_ADMIN']}}},include:fulfillerInclude,orderBy:{fullName:'asc'}})).filter(eligibleFulfiller):[];
  const manualUsers=fulfillers.map(u=>({id:u.id,fullName:u.fullName}));
  const manualRoles=[...new Map(fulfillers.map(u=>[u.role.id,{id:u.role.id,name:u.role.name}])).values()];
  const requestCategories=await db.resourceCategory.findMany({where:{active:true},select:{id:true,name:true},orderBy:{name:'asc'}});
  res.json({ branches, users, roles, employees, manualUsers,manualRoles,requestCategories, canConfigure: canConfigure(actor), canExport: actor.permissions.includes('reports.export') });
}));
router.get('/types', run(async (_req, res) => {
  const actor = principal(res);
  if (!canUse(actor)) { fail(res, 403, 'FORBIDDEN', 'Approvals access required'); return; }
  const types = await db.approvalType.findMany({
    where: canConfigure(actor) ? {} : { active: true },
    include: { versions: { orderBy: { version: 'desc' }, take: 1 } },
    orderBy: { name: 'asc' }
  });
  res.json({ types: types.map(t => ({ id: t.id, code: t.code, name: t.name,
    description: t.description, active: t.active, version: t.currentVersion,
    fields: t.versions[0]?.fields ?? [], steps: t.versions[0]?.steps ?? [],
    beneficiaryRequired: t.versions[0]?.beneficiaryRequired ?? false,
    fulfillmentType:t.versions[0]?.fulfillmentType??'UNCLASSIFIED',
    structuredItemsRequired:t.versions[0]?.structuredItemsRequired??false,partialFulfillmentAllowed:t.versions[0]?.partialFulfillmentAllowed??false,
    manualTarget:t.versions[0]?.manualTargetKind&&t.versions[0]?.manualTargetId?{kind:t.versions[0].manualTargetKind,id:t.versions[0].manualTargetId}:null,
    deadlineDays: t.versions[0]?.deadlineDays ?? 3 })) });
}));
router.post('/types', run(async (req, res) => {
  const actor = principal(res);
  if (!canConfigure(actor)) { fail(res, 403, 'FORBIDDEN', 'Only central administrators can configure request types'); return; }
  const data = configuration.parse(req.body);
  try {
    const result = await serializable(async tx => {
      await validateTargets(tx, data.steps);
      const manual=await manualTargetFields(tx,data.fulfillmentType??'UNCLASSIFIED',data.manualTarget);
      const policy=itemPolicy(data.fulfillmentType??'UNCLASSIFIED',data.partialFulfillmentAllowed);
      const item = await tx.approvalType.create({ data: {
        code: data.code, name: data.name, description: data.description, active: data.active,
        versions: { create: { version: 1, fields: data.fields as Prisma.InputJsonValue,
          steps: data.steps as Prisma.InputJsonValue, deadlineDays: data.deadlineDays,
          beneficiaryRequired: policy.structuredItemsRequired||data.beneficiaryRequired, fulfillmentType:data.fulfillmentType??'UNCLASSIFIED',...manual,...policy } }
      } });
      await audit(tx, actor, 'TYPE_CREATED', null, '', { typeId: item.id, code: item.code, version: 1 });
      return item;
    });
    res.status(201).json({ id: result.id });
  } catch (e) { if (!error(res, e)) throw e; }
}));
router.put('/types/:id', run(async (req, res) => {
  const actor = principal(res);
  if (!canConfigure(actor)) { fail(res, 403, 'FORBIDDEN', 'Only central administrators can configure request types'); return; }
  const typeId = uuid.parse(req.params.id);
  const data = configuration.parse(req.body);
  try {
    await serializable(async tx => {
      const old = await tx.approvalType.findUnique({ where: { id: typeId } });
      if (!old) throw Error('INVALID_STATE');
      if (old.code !== data.code) throw Error('INVALID_STATE'); // immutable code
      await validateTargets(tx, data.steps);
      const previous=await tx.approvalTypeVersion.findUniqueOrThrow({where:{typeId_version:{typeId,version:old.currentVersion}}});
      const newType=data.fulfillmentType??previous.fulfillmentType;
      const priorTarget=previous.manualTargetKind&&previous.manualTargetId?target.parse({kind:previous.manualTargetKind,id:previous.manualTargetId}):null;
      const manual=await manualTargetFields(tx,newType,data.manualTarget===undefined?(newType==='MANUAL_FULFILLMENT'?priorTarget:null):data.manualTarget);
      const policy=itemPolicy(newType,data.partialFulfillmentAllowed??(newType===previous.fulfillmentType?previous.partialFulfillmentAllowed:false));
      const version = old.currentVersion + 1;
      const changed = await tx.approvalType.updateMany({ where: { id: typeId, currentVersion: old.currentVersion },
        data: { name: data.name, description: data.description, active: data.active, currentVersion: version } });
      if (!changed.count) throw Error('INVALID_STATE');
      await tx.approvalTypeVersion.create({ data: {
        typeId, version, fields: data.fields as Prisma.InputJsonValue, steps: data.steps as Prisma.InputJsonValue,
        deadlineDays: data.deadlineDays, beneficiaryRequired: policy.structuredItemsRequired||data.beneficiaryRequired,
        fulfillmentType:newType,...manual,...policy
      } });
      await audit(tx, actor, 'TYPE_VERSION_CREATED', null, '', { typeId, version });
    });
    res.json({ ok: true });
  } catch (e) { if (!error(res, e)) throw e; }
}));
router.get('/', run(async (_req, res) => {
  const actor = principal(res);
  if (!canUse(actor)) { fail(res, 403, 'FORBIDDEN', 'Approvals access required'); return; }
  const where = requestScope(actor);
  const [rows, total] = await Promise.all([
    db.approvalRequest.findMany({ where, include, orderBy: { createdAt: 'desc' }, take: 200 }),
    db.approvalRequest.count({ where })
  ]);
  res.json({ requests: rows.map(row => toJson(row, actor)), total, limited: total > rows.length });
}));
router.post('/', run(async (req, res) => {
  const actor = principal(res);
  if (!canRequest(actor)) { fail(res, 403, 'FORBIDDEN', 'Branch requester permission required'); return; }
  const data = submit.parse(req.body);
  if (!scoped(actor, data.branchId)) { fail(res, 403, 'FORBIDDEN', 'Branch not accessible'); return; }
  try {
    const code = await serializable(async tx => {
      const [branch, type] = await Promise.all([
        tx.branch.findUnique({ where: { id: data.branchId } }),
        tx.approvalType.findUnique({ where: { id: data.typeId },
          include: { versions: { orderBy: { version: 'desc' }, take: 1 } } })
      ]);
      if (!branch?.active) throw Error('BRANCH_INACTIVE');
      if (!type?.active || !type.versions.length) throw Error('TYPE_INACTIVE');
      const version = type.versions[0];
      const steps = configSteps(version.steps);
      validateValues(configFields(version.fields), data.values);
      await validateBeneficiary(tx, data.beneficiaryId, data.branchId, version.beneficiaryRequired,actor);
      const beneficiary=data.beneficiaryId?await tx.user.findUniqueOrThrow({where:{id:data.beneficiaryId},select:{departmentId:true}}):null;
      const items=await prepareItems(tx,version.structuredItemsRequired,data.items,1);
      const ids = await reviewerIds(tx, steps, actor.userId);
      const counter = await tx.approvalCounter.upsert({
        where: { name: 'request' }, create: { name: 'request', nextNumber: 2 },
        update: { nextNumber: { increment: 1 } }
      });
      const code = 'REQ-' + String(counter.nextNumber - 1).padStart(5, '0');
      const created = await tx.approvalRequest.create({ data: {
        code, typeId: type.id, versionId: version.id, requesterId: actor.userId,
        beneficiaryId: data.beneficiaryId,
        manualBeneficiaryDepartmentId:version.fulfillmentType==='MANUAL_FULFILLMENT'?beneficiary?.departmentId??null:null,
        assignmentBeneficiaryDepartmentId:version.structuredItemsRequired?beneficiary?.departmentId??null:null,
        items:{create:items},
        branchId: data.branchId, title: data.title, reason: data.reason,
        amount: data.amount === null ? null : new Prisma.Decimal(data.amount.toFixed(2)),
        values: data.values as Prisma.InputJsonValue,
        dueAt: new Date(Date.now() + version.deadlineDays * 86_400_000),
        reviews: { create: ids.flatMap((userIds, index) => userIds.map(reviewerId => ({ step: index, reviewerId }))) }
      } });
      const images=await saveImages(tx,created.id,configFields(version.fields),data.images);
      await audit(tx, actor, 'SUBMITTED', created.id, '',
        { typeId: type.id, version: version.version, beneficiaryId: data.beneficiaryId, branchId: data.branchId,images,itemRevision:1,itemCount:items.length });
      return code;
    });
    res.status(201).json({ code });
  } catch (e) { if (!error(res, e)) throw e; }
}));
router.get('/:id/images/:imageId',run(async(req,res)=>{
 const actor=principal(res);const id=uuid.parse(req.params.id),imageId=uuid.parse(req.params.imageId);
 const row=await db.approvalRequest.findUnique({where:{id},include});
 if(!row||!visible(actor,row)){fail(res,404,'NOT_FOUND','Image not found');return;}
 const file=await db.approvalImage.findFirst({where:{id:imageId,requestId:id,active:true}});
 if(!file){fail(res,404,'NOT_FOUND','Image not found');return;}
 res.setHeader('Cache-Control','private, no-store');
 res.setHeader('X-Content-Type-Options','nosniff');
 res.setHeader('Content-Security-Policy',"default-src 'none'; sandbox");
 res.setHeader('Content-Disposition',(req.query.download==='1'?'attachment':'inline')+"; filename*=UTF-8''"+encodeURIComponent(file.filename));
 res.type(file.mimeType).send(Buffer.from(file.content));
}));
router.get('/:id', run(async (req, res) => {
  const actor = principal(res);
  const id = uuid.parse(req.params.id);
  const row = await db.approvalRequest.findUnique({ where: { id }, include });
  if (!row || !visible(actor, row)) { fail(res, 404, 'NOT_FOUND', 'Request not found'); return; }
  res.json({ request: toJson(row, actor) });
}));
router.post('/:id/decision', run(async (req, res) => {
  const actor = principal(res);
  if (!canReview(actor)) { fail(res, 403, 'FORBIDDEN', 'Only authorized back-office reviewers can decide requests'); return; }
  const id = uuid.parse(req.params.id);
  const data = decide.parse(req.body);
  try {
    await serializable(async tx => {
      const row = await tx.approvalRequest.findUnique({ where: { id },
        include: { reviews: true, version: true } });
      if (!row || row.requesterId === actor.userId) throw Error('REVIEW_NOT_ASSIGNED');
      if (row.status !== 'PENDING') throw Error('INVALID_STATE');
      const reviewer = row.reviews.find(r => r.step === row.currentStep && r.reviewerId === actor.userId && r.status === 'PENDING');
      if (!reviewer) throw Error('REVIEW_NOT_ASSIGNED');
      const updated = await tx.approvalReview.updateMany({ where: { id: reviewer.id, status: 'PENDING' },
        data: { status: data.decision, comment: data.comment, decidedAt: new Date() } });
      if (!updated.count) throw Error('INVALID_STATE');
      const active = row.reviews.filter(r => r.step === row.currentStep);
      const step = configSteps(row.version.steps)[row.currentStep];
      if (!step) throw Error('WORKFLOW_INVALID');
      const advance = data.decision === 'APPROVED' &&
        (step.mode === 'ANY' || active.every(r => r.id === reviewer.id || r.status === 'APPROVED'));
      const finish = advance && row.currentStep + 1 >= configSteps(row.version.steps).length;
      const newStatus: ApprovalRequestStatus = data.decision === 'REJECTED' ? 'REJECTED' :
        data.decision === 'CHANGES_REQUESTED' ? 'CHANGES_REQUESTED' :
        finish ? 'APPROVED' : 'PENDING';
      if (data.decision !== 'APPROVED' || (advance && step.mode === 'ANY')) {
        await tx.approvalReview.updateMany({ where: {
          requestId: id, step: row.currentStep, status: 'PENDING', id: { not: reviewer.id }
        }, data: { status: 'SKIPPED' } });
      }
      const changed = await tx.approvalRequest.updateMany({ where: { id, status: 'PENDING', currentStep: row.currentStep },
        data: {
          status: newStatus, currentStep: advance ? row.currentStep + 1 : row.currentStep,
          completedAt: ['APPROVED', 'REJECTED'].includes(newStatus) ? new Date() : null
        } });
      if (!changed.count) throw Error('INVALID_STATE');
      await audit(tx, actor, 'REVIEW_' + data.decision, id, data.comment,
        { step: row.currentStep, advanced: advance, completed: finish });
    });
    res.json({ ok: true });
  } catch (e) { if (!error(res, e)) throw e; }
}));
router.post('/:id/resubmit', run(async (req, res) => {
  const actor = principal(res);
  if(!canRequest(actor)){fail(res,403,'FORBIDDEN','Requester permission required');return;}
  const id = uuid.parse(req.params.id);
  const data = resubmit.parse(req.body);
  try {
    await serializable(async tx => {
      const row = await tx.approvalRequest.findUnique({ where: { id }, include: { version: true } });
      if (!row || row.requesterId !== actor.userId) throw Error('REVIEW_NOT_ASSIGNED');
      if (row.status !== 'CHANGES_REQUESTED') throw Error('INVALID_STATE');
      validateValues(configFields(row.version.fields), data.values);
      const beneficiaryId = data.beneficiaryId === undefined ? row.beneficiaryId : data.beneficiaryId;
      await validateBeneficiary(tx, beneficiaryId, row.branchId, row.version.beneficiaryRequired,actor);
      const beneficiary=beneficiaryId?await tx.user.findUniqueOrThrow({where:{id:beneficiaryId},select:{departmentId:true}}):null;
      const currentItems=await tx.approvalRequestItem.findMany({where:{requestId:id,revision:row.itemRevision},orderBy:{position:'asc'}});
      const revision=row.version.structuredItemsRequired?row.itemRevision+1:row.itemRevision;
      const items=await prepareItems(tx,row.version.structuredItemsRequired,data.items??currentItems.map(i=>({categoryId:i.categoryId,quantity:i.requestedQuantity,specification:i.specification})),revision);
      const updated = await tx.approvalRequest.updateMany({
        where: { id, status: 'CHANGES_REQUESTED',itemRevision:row.itemRevision },
        data: { status: 'PENDING', currentStep: 0, beneficiaryId,
          manualBeneficiaryDepartmentId:row.version.fulfillmentType==='MANUAL_FULFILLMENT'?beneficiary?.departmentId??null:null,
          assignmentBeneficiaryDepartmentId:row.version.structuredItemsRequired?beneficiary?.departmentId??null:null,itemRevision:revision,
          values: data.values as Prisma.InputJsonValue,
          reason: data.reason, completedAt: null, dueAt: new Date(Date.now() + row.version.deadlineDays * 86_400_000) }
      });
      if (!updated.count) throw Error('INVALID_STATE');
      if(items.length)await tx.approvalRequestItem.createMany({data:items.map(item=>({...item,requestId:id}))});
      await tx.approvalReview.updateMany({ where: { requestId: id }, data: {
        status: 'PENDING', decidedAt: null, comment: ''
      } });
      const images=await saveImages(tx,id,configFields(row.version.fields),data.images);
      await audit(tx, actor, 'RESUBMITTED', id, '', { retainedVersion: row.version.version, beneficiaryId,images,itemRevision:revision,previousItemRevision:row.itemRevision,itemCount:items.length });
    });
    res.json({ ok: true });
  } catch (e) { if (!error(res, e)) throw e; }
}));
// This endpoint is deliberately limited to note-only manual work. It never
// creates or completes an Assignment, Transfer, Inventory, License or Maintenance operation.
router.post('/:id/manual-completion',run(async(req,res)=>{
  const actor=principal(res);
  if(!canFulfill(actor)){fail(res,403,'FORBIDDEN','Fulfillment permission required');return;}
  const id=uuid.parse(req.params.id);
  const data=z.object({note:z.string().trim().min(1).max(2000),confirmed:z.literal(true)}).strict().parse(req.body);
  try{
    await serializable(async tx=>{
      const row=await tx.approvalRequest.findUnique({where:{id},include});
      if(!row||!assignedFulfiller(actor,row))throw Error('FULFILLMENT_FORBIDDEN');
      const current=await tx.user.findUnique({where:{id:actor.userId},include:fulfillerInclude});
      if(!current||!eligibleFulfiller(current)||current.roleId!==actor.roleId)throw Error('FULFILLMENT_FORBIDDEN');
      if(row.status!=='APPROVED'||row.manualCompletion)throw Error('INVALID_STATE');
      const branch=await tx.branch.findUnique({where:{id:row.branchId},select:{active:true}});
      if(!branch?.active)throw Error('FULFILLMENT_SCOPE_CHANGED');
      if(row.beneficiaryId){
        const beneficiary=await tx.user.findUnique({where:{id:row.beneficiaryId},select:{active:true,branchId:true,departmentId:true}});
        if(!beneficiary?.active||beneficiary.branchId!==row.branchId||beneficiary.departmentId!==row.manualBeneficiaryDepartmentId)throw Error('FULFILLMENT_SCOPE_CHANGED');
      }
      const completion=await tx.approvalManualCompletion.create({data:{requestId:id,actorId:actor.userId,actorName:current.fullName,note:data.note}});
      await audit(tx,actor,'MANUAL_COMPLETED',id,data.note,{completedAt:completion.completedAt.toISOString(),versionId:row.versionId});
    });
    res.json({ok:true});
  }catch(e){if(!error(res,e))throw e;}
}));
router.post('/:id/cancel', run(async (req, res) => {
  const actor = principal(res);
  const id = uuid.parse(req.params.id);
  try {
    await serializable(async tx => {
      const row = await tx.approvalRequest.findUnique({ where: { id }, select: { status: true, requesterId: true } });
      if (!row || row.requesterId !== actor.userId) throw Error('REVIEW_NOT_ASSIGNED');
      if (!['PENDING', 'CHANGES_REQUESTED'].includes(row.status)) throw Error('INVALID_STATE');
      const updated = await tx.approvalRequest.updateMany({ where: { id, status: row.status },
        data: { status: 'CANCELLED', completedAt: new Date() } });
      if (!updated.count) throw Error('INVALID_STATE');
      await tx.approvalReview.updateMany({ where: { requestId: id, status: 'PENDING' }, data: { status: 'SKIPPED' } });
      await audit(tx, actor, 'CANCELLED', id);
    });
    res.json({ ok: true });
  } catch (e) { if (!error(res, e)) throw e; }
}));
router.post('/export/csv', run(async (req, res) => {
  const actor = principal(res);
  if (!actor.permissions.includes('reports.export')) { fail(res, 403, 'FORBIDDEN', 'Export permission required'); return; }
  const ids = exportInput.parse(req.body).requestIds;
  if (new Set(ids).size !== ids.length) { fail(res, 400, 'INVALID_SELECTION', 'Duplicate request'); return; }
  const rows = await db.approvalRequest.findMany({ where: { id: { in: ids }, AND: [requestScope(actor)] },
    include, orderBy: { createdAt: 'desc' } });
  if (rows.length !== ids.length) { fail(res, 403, 'FORBIDDEN', 'One or more requests are not accessible'); return; }
  const header = ['Request ID','Title','Type','Version','Requester','Requested for','Branch','Approval status','Fulfillment type','Fulfillment status','Current requested items','Step','Created UTC','Due UTC'];
  const output = [header.map(csv).join(','),
    ...rows.map(r => [r.code,r.title,r.type.name,r.version.version,r.requester.fullName,r.beneficiary?.fullName ?? '',r.branch.name,
      r.status,r.version.fulfillmentType,fulfillmentStatus(r),r.items.filter(i=>i.revision===r.itemRevision).map(i=>i.categoryName+' × '+i.requestedQuantity+(i.specification?' ('+i.specification+')':'')).join('; '),r.currentStep+1,r.createdAt.toISOString(),r.dueAt?.toISOString() ?? ''].map(csv).join(','))].join('\r\n');
  await db.securityAuditEvent.create({ data: { action: 'APPROVAL_REQUESTS_EXPORTED', success: true,
    actorUserId: actor.userId, details: JSON.stringify({ count: ids.length }) } });
  res.setHeader('Content-Type', 'text/csv; charset=utf-8');
  res.setHeader('Content-Disposition', 'attachment; filename="approval-requests.csv"');
  res.send('\uFEFF' + output);
}));

export default router;
