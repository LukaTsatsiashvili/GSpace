import { departmentManager,departmentMatches,memberScope,resourceDepartmentScope,assignmentDepartmentScope,canManageDepartmentAssignment } from '../security/department-scope.js';
import { AssignmentItemStatus, AssignmentKind, Prisma, ResourceStatus } from '@prisma/client';
import { Router, type NextFunction, type Request, type Response } from 'express';
import { z } from 'zod';
import { db } from '../db.js';
import { canAccessBranch } from '../security/access-policy.js';
import { principal, requireAuth, type AuthPrincipal } from '../security/auth.js';

const router = Router();
const run = (fn: (req: Request, res: Response) => Promise<void>) =>
  (req: Request, res: Response, next: NextFunction) => { fn(req, res).catch(next); };
const fail = (res: Response, status: number, code: string, message: string) =>
  res.status(status).json({ error: { code, message } });
const id = z.string().uuid();
const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable().default(null);
const condition = z.enum(['Excellent', 'Good', 'Fair', 'Damaged', 'Poor']);
const notes = z.string().trim().max(2000).default('');
const assignmentInput = z.object({
  recipientId: id, resourceIds: z.array(id).min(1).max(25),
  dueAt: date, notes
}).strict();
const evidenceInput = z.object({
  filename: z.string().min(1).max(180),
  mimeType: z.enum(['image/jpeg', 'image/png', 'image/webp']),
  base64: z.string().min(1).max(2_900_000)
}).strict();
const receiptInput = z.object({ onBehalfOf: z.boolean().default(false), decisions: z.array(z.object({
  itemId: id, decision: z.enum(['ACCEPT', 'REPORT_ISSUE']),
  notes: z.string().trim().max(1000).default(''), damageReported: z.boolean().default(false), evidence: evidenceInput.optional()
}).strict()).min(1).max(25) }).strict();
const itemIdsInput = z.object({ itemIds: z.array(id).min(1).max(25) }).strict();
const verifyInput = z.object({ items: z.array(z.object({
  itemId: id, condition
}).strict()).min(1).max(25) }).strict();
const transferInput = itemIdsInput.extend({ recipientId: id, notes, dueAt: date });
// Condition and type eligibility is shared by lookup and mutation paths.
const issuableConditions=['Excellent','Good','Fair','Poor'];
const issueEligibility:Prisma.ResourceWhereInput={
  resourceType:'Physical Asset',status:'AVAILABLE',condition:{in:issuableConditions},
  maintenanceIncidents:{none:{status:{in:['Open','In progress','Resolved']}}},
  assignmentItems:{none:{status:{in:['PENDING','ACCEPTED','ISSUE_REPORTED','RETURN_REQUESTED','TRANSFER_PENDING']}}},
  transferItems:{none:{transfer:{status:{in:['Pending approval','Ready to dispatch','In transit','Awaiting receipt','Partially received','Issue reported']}}}}
};
function checkIssueCondition(assets:{condition:string;resourceType:string}[],reason:string){
  if(assets.some(a=>a.resourceType!=='Physical Asset'||!issuableConditions.includes(a.condition)))throw Error('INELIGIBLE_RESOURCE');
  if(assets.some(a=>a.condition==='Poor')&&reason.trim().length<10)throw Error('POOR_REASON_REQUIRED');
}

type Actor = AuthPrincipal;
const isCentral = (actor: Actor) => actor.roleKey === 'SYSTEM_ADMIN' || actor.roleKey === 'COMPANY_ADMIN';
const manages = (actor: Actor, branchId: string) =>
  actor.permissions.includes('assignments.manage') && canAccessBranch(actor.roleKey, actor.branchId, branchId);
const canSee = (actor: Actor, assignment: { branchId: string; recipientId: string }) =>
  manages(actor, assignment.branchId) || actor.userId === assignment.recipientId;
const writableError: Record<string, [number, string]> = {
  FORBIDDEN: [403, 'You are not authorized for this assignment'],
  NOT_FOUND: [404, 'Assignment was not found'],
  INVALID_RECIPIENT: [400, 'Choose an active recipient in the resource branch'],
  INVALID_ASSETS: [400, 'Choose resources from one accessible branch'],
  NOT_AVAILABLE: [409, 'One or more selected resources are no longer available'],
  INVALID_ITEM: [409, 'An assignment item has changed; reload and retry'],
  EVIDENCE_REQUIRED: [400, 'Photo evidence is required for damaged items'],
  INVALID_EVIDENCE: [400, 'Photo must be a valid JPEG, PNG or WebP up to 2 MB'],
  INVALID_DATE: [400, 'Return due date is not valid'],
  INACTIVE_BRANCH: [400, 'The resource branch is inactive'],
  ALREADY_ISSUED: [409, 'This resource already has an open handover'],
  INELIGIBLE_RESOURCE: [409, 'Only eligible physical assets may be issued; damaged assets require assessment'],
  POOR_REASON_REQUIRED: [400, 'Explain the decision to issue a Poor-condition resource (at least 10 characters)'],
  INDEPENDENT_CONFIRMATION: [403, 'An independent authorized manager must record the physical handover'],
  SAME_RECIPIENT: [400, 'Select a different recipient for transfer'],
  MANAGER_NOTE_REQUIRED: [400, 'Describe the physical handover (at least 10 characters) when confirming for an employee']
};
function handleError(error: unknown, res: Response) {
  if (error instanceof Error && writableError[error.message]) {
    const [status, message] = writableError[error.message];
    fail(res, status, error.message, message);
    return true;
  }
  if (error instanceof Prisma.PrismaClientKnownRequestError &&
      (error.code === 'P2034' || error.code === 'P2002' || error.code === 'P2003')) {
    fail(res, 409, 'CONCURRENT_UPDATE', 'The resource or handover changed; reload and retry');
    return true;
  }
  return false;
}
function asDate(value: string | null) {
  if (!value) return null;
  const parsed = new Date(value + 'T00:00:00.000Z');
  if (Number.isNaN(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== value) throw Error('INVALID_DATE');
  return parsed;
}
function unique(values: string[]) { return new Set(values).size === values.length; }
async function serializable<T>(fn: (tx: Prisma.TransactionClient) => Promise<T>): Promise<T> {
  for (let attempt = 0; attempt < 3; attempt++) {
    try { return await db.$transaction(fn, { isolationLevel: Prisma.TransactionIsolationLevel.Serializable }); }
    catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2034' && attempt < 2) continue;
      throw error;
    }
  }
  throw Error('INVALID_ITEM');
}
async function nextCode(tx: Prisma.TransactionClient) {
  const counter = await tx.assignmentCounter.upsert({
    where: { name: 'assignment' },
    create: { name: 'assignment', nextNumber: 2 },
    update: { nextNumber: { increment: 1 } }
  });
  return 'ASG-' + String(counter.nextNumber - 1).padStart(5, '0');
}
const include = {
  branch: { select: { id: true, name: true } },
  recipient: { select: { id: true, fullName: true } },
  issuedBy: { select: { id: true, fullName: true } },
  items: { include: {
    resource: { select: { id: true, assetCode: true, name: true, branchId: true, departmentId:true, condition: true } },
    evidence: { select: { id: true, filename: true, mimeType: true, byteSize: true } },
    sourceItem: { select: { assignment: { select: { recipientId: true } } } }
  }, orderBy: { createdAt: 'asc' } },
  events: { orderBy: { createdAt: 'desc' }, take: 100 }
} satisfies Prisma.AssignmentInclude;
type Row = Prisma.AssignmentGetPayload<{ include: typeof include }>;
function state(items: Row['items']): string {
  const statuses = items.map(x => x.status);
  if (statuses.every(s => s === 'CANCELLED')) return 'Cancelled';
  if (statuses.every(s => ['RETURNED', 'TRANSFERRED', 'CANCELLED'].includes(s))) return 'Completed';
  if (statuses.some(s => s === 'RETURN_REQUESTED')) return 'Return requested';
  if (statuses.some(s => s === 'ISSUE_REPORTED')) return 'Issue reported';
  if (statuses.some(s => s === 'TRANSFER_PENDING')) return 'Transfer pending';
  if (statuses.some(s => s === 'PENDING')) return statuses.some(s => s === 'ACCEPTED') ? 'Partially accepted' : 'Pending confirmation';
  return 'Active';
}
function serialize(row: Row) {
  return {
    id: row.id, code: row.code, kind: row.kind,
    branchId: row.branchId, branch: row.branch.name,
    recipientId: row.recipientId, employee: row.recipient.fullName,
    issuedBy: row.issuedBy.fullName, issued: row.createdAt, returnDue: row.dueAt,
    status: state(row.items), notes: row.notes,
    assets: row.items.map(item => ({
      itemId: item.id, resourceId: item.resourceId,
      id: item.resource.assetCode, name: item.resource.name, condition: item.conditionOnIssue,
      departmentId:item.resource.departmentId,currentCondition:item.resource.condition,
      receipt: item.status, sourceItemId: item.sourceItemId,
      sourceRecipientId: item.sourceItem?.assignment.recipientId ?? null,
      evidence: item.evidence && { filename: item.evidence.filename, mimeType: item.evidence.mimeType, byteSize: item.evidence.byteSize },
      receiptNotes: item.receiptNotes, acceptedAt: item.acceptedAt, returnedAt: item.returnedAt,
      returnCondition: item.returnCondition
    })),
    activity: row.events.map(event => ({
      id: event.id, title: event.action.replace(/_/g, ' '),
      detail: event.actorName + ' · ' + event.createdAt.toISOString(),
      details: event.details
    }))
  };
}
async function event(tx: Prisma.TransactionClient, assignmentId: string, actor: Actor,
  action: string, itemId: string | null = null, details: Prisma.InputJsonValue = {}) {
  await tx.assignmentEvent.create({ data: {
    assignmentId, action, actorId: actor.userId, actorName: actor.fullName,
    itemId, details
  } });
  await tx.securityAuditEvent.create({ data: {
    action: 'ASSIGNMENT_' + action, success: true, actorUserId: actor.userId,
    details: JSON.stringify({ assignmentId, itemId, details })
  } });
}
async function resourceEvent(tx: Prisma.TransactionClient, resource: {
  id: string; assetCode: string; name: string; category: string; branchId: string;departmentId?:string|null;
  condition: string; status: ResourceStatus; location: string
}, actor: Actor, action: string, nextStatus: ResourceStatus, nextCondition = resource.condition) {
  await tx.resourceAuditEvent.create({ data: {
    resourceId: resource.id, assetCode: resource.assetCode, action,
    actorId: actor.userId, actorName: actor.fullName,
    before: { status: resource.status, condition: resource.condition },
    after: { status: nextStatus, condition: nextCondition }
  } });
}
function evidenceFile(file?: z.infer<typeof evidenceInput>) {
  if (!file) return null;
  if (!/^[^\\/\x00-\x1f]+\.(?:jpe?g|png|webp)$/i.test(file.filename) ||
    !/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(file.base64))
    throw Error('INVALID_EVIDENCE');
  const data = Buffer.from(file.base64, 'base64');
  if (!data.length || data.length > 2 * 1024 * 1024) throw Error('INVALID_EVIDENCE');
  const valid = file.mimeType === 'image/png' ?
    data.subarray(0, 8).equals(Buffer.from('89504e470d0a1a0a', 'hex')) :
    file.mimeType === 'image/jpeg' ? data.subarray(0, 3).equals(Buffer.from('ffd8ff', 'hex')) :
    data.subarray(0, 4).toString('ascii') === 'RIFF' && data.subarray(8, 12).toString('ascii') === 'WEBP';
  if (!valid) throw Error('INVALID_EVIDENCE');
  return { filename: file.filename, mimeType: file.mimeType, byteSize: data.length, content: Uint8Array.from(data) };
}
function invalidPayload<T>(res: Response, result: z.SafeParseReturnType<unknown, T>): result is z.SafeParseError<unknown> {
  if (!result.success) {
    fail(res, 400, 'INVALID_INPUT', 'Check the selected resources, recipient and input values');
    return true;
  }
  return false;
}
async function load(tx: Prisma.TransactionClient, assignmentId: string) {
  const row = await tx.assignment.findUnique({ where: { id: assignmentId }, include: { items: {
    include: { resource: true, sourceItem: true }
  } } });
  if (!row) throw Error('NOT_FOUND');
  return row;
}

router.use(requireAuth);

// Live lookup data scoped to the actor, never mock resources or inactive users.
router.get('/lookups', run(async (_req, res) => {
  const actor = principal(res);
  const authorized = actor.permissions.includes('assignments.manage');
  const where = isCentral(actor) ? {} : { branchId: actor.branchId };
  // Any employee may initiate a same-branch handover of their own accepted items.
  // Only managers receive available inventory and broad branch lookups.
  const [people, resources, branches] = await Promise.all([
    db.user.findMany({ where: { ...(authorized ? where : { branchId: actor.branchId }), ...memberScope(actor), active: true },
      select: { id: true, fullName: true, branchId: true, departmentId:true }, orderBy: { fullName: 'asc' } }),
    authorized ? db.resource.findMany({ where: { ...where,...resourceDepartmentScope(actor), ...issueEligibility, branch: { active: true } },
      select: { id: true, assetCode: true, name: true, condition: true, branchId: true,departmentId:true },
      orderBy: { assetCode: 'asc' }, take: 500 }) : Promise.resolve([]),
    authorized ? db.branch.findMany({ where: { ...(isCentral(actor) ? {} : { id: actor.branchId }), active: true },
      select: { id: true, name: true } }) : Promise.resolve([])
  ]);
  res.json({ recipients: people, availableAssets: resources, branches, canManage: authorized });
}));

router.get('/', run(async (_req, res) => {
  const actor = principal(res);
  const personal: Prisma.AssignmentWhereInput = { OR: [
    { recipientId: actor.userId },
    { kind: 'EMPLOYEE_TRANSFER', items: { some: {
      sourceItem: { assignment: { recipientId: actor.userId } }
    } } }
  ] };
  const where: Prisma.AssignmentWhereInput = actor.permissions.includes('assignments.manage') ?
    isCentral(actor) ? {} : departmentManager(actor)?assignmentDepartmentScope(actor):{ OR: [{ branchId: actor.branchId }, personal] } : personal;
  const rows = await db.assignment.findMany({ where, include, orderBy: { createdAt: 'desc' }, take: 200 });
  const total = await db.assignment.count({ where });
  const all = rows.map(serialize);
  res.setHeader('Cache-Control', 'no-store');
  res.json({
    assignments: all, truncated: total > rows.length,
    summary: {
      active: all.filter(x => x.status === 'Active' || x.status === 'Partially accepted').length,
      pending: all.filter(x => x.status === 'Pending confirmation').length,
      returns: all.filter(x => x.status === 'Return requested').length,
      completed: all.filter(x => x.status === 'Completed').length
    }
  });
}));

// Export only the explicitly selected, accessible handovers. One row per item
// preserves individual confirmation and return outcomes in Excel-compatible CSV.
// Access matches the resource register's reports.export permission.
router.post('/export', run(async (req, res) => {
  const parsed = z.object({ ids: z.array(id).min(1).max(200) }).strict().safeParse(req.body);
  if (!parsed.success || !unique(parsed.data.ids)) {
    fail(res, 400, 'INVALID_INPUT', 'Select between 1 and 200 distinct assignments'); return;
  }
  const actor = principal(res);
  if (!actor.permissions.includes('reports.export')) {
    fail(res, 403, 'FORBIDDEN', 'Report export permission is required'); return;
  }
  const personal: Prisma.AssignmentWhereInput = { OR: [
    { recipientId: actor.userId },
    { kind: 'EMPLOYEE_TRANSFER', items: { some: {
      sourceItem: { assignment: { recipientId: actor.userId } }
    } } }
  ] };
  const permitted: Prisma.AssignmentWhereInput = actor.permissions.includes('assignments.manage') ?
    isCentral(actor) ? {} : departmentManager(actor)?assignmentDepartmentScope(actor):{ OR: [{ branchId: actor.branchId }, personal] } : personal;
  const selected = await db.assignment.findMany({
    where: { AND: [permitted, { id: { in: parsed.data.ids } }] },
    include,
    orderBy: { createdAt: 'desc' }
  });
  if (selected.length !== parsed.data.ids.length) {
    fail(res, 403, 'FORBIDDEN', 'Some selected assignments are outside your access scope'); return;
  }
  const encodeCsv = (input: unknown) => {
    const raw = String(input ?? '').replace(/[\r\n]+/g, ' ');
    const safe = /^\s*[=+\-@]/.test(raw) ? "'" + raw : raw;
    return '"' + safe.replace(/"/g, '""') + '"';
  };
  const headers = ['Assignment ID', 'Handover type', 'Branch', 'Recipient',
    'Issued by', 'Issued at', 'Return due', 'Assignment status', 'Resource ID',
    'Resource name', 'Item status', 'Condition on issue', 'Condition on return',
    'Accepted at', 'Returned at', 'Handover notes', 'Receipt notes'];
  const rows = selected.flatMap(assignment => assignment.items.map(item => [
    assignment.code, assignment.kind, assignment.branch.name,
    assignment.recipient.fullName, assignment.issuedBy.fullName,
    assignment.createdAt.toISOString(), assignment.dueAt?.toISOString() ?? '',
    state(assignment.items), item.resource.assetCode, item.resource.name,
    item.status, item.conditionOnIssue, item.returnCondition ?? '',
    item.acceptedAt?.toISOString() ?? '', item.returnedAt?.toISOString() ?? '',
    assignment.notes, item.receiptNotes
  ]));
  await db.securityAuditEvent.create({ data: {
    action: 'ASSIGNMENTS_EXPORTED', success: true, actorUserId: actor.userId,
    details: JSON.stringify({ assignmentCount: selected.length, itemCount: rows.length })
  } });
  res.setHeader('Cache-Control', 'private, no-store');
  res.setHeader('Content-Type', 'text/csv; charset=utf-8');
  res.setHeader('Content-Disposition', 'attachment; filename="gspace-assignments.csv"');
  res.send('\uFEFF' + [headers, ...rows].map(row => row.map(encodeCsv).join(',')).join('\r\n'));
}));

router.get('/:assignmentId', run(async (req, res) => {
  const actor = principal(res);
  const row = await db.assignment.findUnique({ where: { id: req.params.assignmentId }, include });
  if (!row || !await canManageDepartmentAssignment(db,actor,row.id) || !(canSee(actor, row) || row.items.some(item =>
    item.sourceItem?.assignment.recipientId === actor.userId))) {
    fail(res, 404, 'NOT_FOUND', 'Assignment not found'); return;
  }
  res.json({ assignment: serialize(row) });
}));

// Attachments are private and may only be downloaded by the recipient or
// an authorized branch manager. Never expose raw photo content in list APIs.
router.get('/:assignmentId/items/:itemId/evidence', run(async (req, res) => {
  const actor = principal(res);
  const assignment = await db.assignment.findUnique({
    where: { id: req.params.assignmentId },
    select: { branchId: true, recipientId: true }
  });
  if (!assignment || !await canManageDepartmentAssignment(db,actor,req.params.assignmentId) || !canSee(actor, assignment)) {
    fail(res, 404, 'NOT_FOUND', 'Assignment not found'); return;
  }
  const item = await db.assignmentItem.findFirst({
    where: { id: req.params.itemId, assignmentId: req.params.assignmentId },
    include: { evidence: true }
  });
  if (!item?.evidence) { fail(res, 404, 'NOT_FOUND', 'Evidence not found'); return; }
  res.setHeader('Cache-Control', 'private, no-store');
  res.setHeader('Content-Type', item.evidence.mimeType);
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Content-Security-Policy', "default-src 'none'; sandbox");
  res.setHeader('Content-Disposition', 'attachment; filename="assignment-evidence"; filename*=UTF-8\'\'' +
    encodeURIComponent(item.evidence.filename));
  res.send(Buffer.from(item.evidence.content));
}));

router.post('/', run(async (req, res) => {
  const parsed = assignmentInput.safeParse(req.body);
  if (invalidPayload(res, parsed)) return;
  const actor = principal(res);
  const input = parsed.data;
  if (!actor.permissions.includes('assignments.manage')) { fail(res, 403, 'FORBIDDEN', 'Assignment management permission is required'); return; }
  if (!unique(input.resourceIds)) { fail(res, 400, 'INVALID_INPUT', 'Do not select the same resource twice'); return; }
  try {
    const dueAt = asDate(input.dueAt);
    const created = await serializable(async tx => {
      const assets = await tx.resource.findMany({ where: { id: { in: input.resourceIds } } });
      if (assets.length !== input.resourceIds.length || !unique(assets.map(x => x.id))) throw Error('INVALID_ASSETS');
      const branchId = assets[0].branchId;
      if (!manages(actor, branchId) || assets.some(x => x.branchId !== branchId || !departmentMatches(actor,x.departmentId))) throw Error('INVALID_ASSETS');
      const branch = await tx.branch.findUniqueOrThrow({ where: { id: branchId } });
      if (!branch.active) throw Error('INACTIVE_BRANCH');
      const recipient = await tx.user.findUnique({ where: { id: input.recipientId } });
      if (!recipient?.active || recipient.branchId !== branchId || !departmentMatches(actor,recipient.departmentId) || assets.some(x=>x.departmentId!==recipient.departmentId)) throw Error('INVALID_RECIPIENT');
      if(assets.some(asset=>asset.status!=='AVAILABLE'))throw Error('NOT_AVAILABLE');
      checkIssueCondition(assets,input.notes);
      for (const asset of assets) {
        const updated = await tx.resource.updateMany({
          where: { id: asset.id, ...issueEligibility }, data: { status: 'ASSIGNED' }
        });
        if (updated.count !== 1) throw Error('NOT_AVAILABLE');
        await resourceEvent(tx, asset, actor, 'ASSIGNMENT_ISSUED', 'ASSIGNED');
      }
      const assignment = await tx.assignment.create({
        data: { code: await nextCode(tx), kind: 'BRANCH_ISSUE', recipientId: recipient.id,
          issuedById: actor.userId, branchId, dueAt, notes: input.notes,
          items: { create: assets.map(asset => ({
            resourceId: asset.id, conditionOnIssue: asset.condition
          })) } }
      });
      await event(tx, assignment.id, actor, 'CREATED', null,
        { recipientId: recipient.id, assetCodes: assets.map(x => x.assetCode) });
      return assignment;
    });
    res.status(201).json({ id: created.id, code: created.code });
  } catch (error) { if (!handleError(error, res)) throw error; }
}));

router.post('/:assignmentId/receipt', run(async (req, res) => {
  const parsed = receiptInput.safeParse(req.body);
  if (invalidPayload(res, parsed)) return;
  if (!unique(parsed.data.decisions.map(x => x.itemId))) {
    fail(res, 400, 'INVALID_INPUT', 'An item can only have one decision per request'); return;
  }
  const actor = principal(res);
  try {
    // Validate file signatures before any DB writes.
    const files = parsed.data.decisions.map(d => evidenceFile(d.evidence));
    await serializable(async tx => {
      const assignment = await load(tx, req.params.assignmentId);
      if(!await canManageDepartmentAssignment(tx,actor,assignment.id))throw Error('FORBIDDEN');
      const onBehalfOf = assignment.recipientId !== actor.userId;
      if (!onBehalfOf) throw Error('INDEPENDENT_CONFIRMATION');
      if (!parsed.data.onBehalfOf || !manages(actor, assignment.branchId))throw Error('FORBIDDEN');
      if (onBehalfOf && parsed.data.decisions.some(d => d.notes.trim().length < 10))
        throw Error('MANAGER_NOTE_REQUIRED');
      for (const [i, d] of parsed.data.decisions.entries()) {
        const item = assignment.items.find(item => item.id === d.itemId);
        if (!item || item.status !== 'PENDING') throw Error('INVALID_ITEM');
        if ((item.conditionOnIssue === 'Damaged' || d.damageReported) && !files[i]) throw Error('EVIDENCE_REQUIRED');
        const next: AssignmentItemStatus = d.decision === 'ACCEPT' ? 'ACCEPTED' : 'ISSUE_REPORTED';
        const result = await tx.assignmentItem.updateMany({
          where: { id: item.id, status: 'PENDING' },
          data: { status: next, receiptNotes: d.notes, acceptedAt: d.decision === 'ACCEPT' ? new Date() : null }
        });
        if (result.count !== 1) throw Error('INVALID_ITEM');
        if (files[i]) await tx.assignmentEvidence.create({ data: { itemId: item.id, ...files[i]! } });
        if (item.sourceItemId && next === 'ACCEPTED') {
          const changed = await tx.assignmentItem.updateMany({
            where: { id: item.sourceItemId, status: 'TRANSFER_PENDING' }, data: { status: 'TRANSFERRED' }
          });
          if (changed.count !== 1) throw Error('INVALID_ITEM');
          // Custody transfer never modifies organizational ownership.
        }
        await event(tx, assignment.id, actor, next, item.id, {
          resourceId: item.resourceId, damageReported: d.damageReported,
          confirmationMode: onBehalfOf ? 'MANAGER_RECORDED_PHYSICAL_HANDOVER' : 'RECIPIENT_ACKNOWLEDGED',
          recordedByUserId: actor.userId, recipientId: assignment.recipientId,
          note: d.notes
        });
      }
    });
    res.json({ ok: true });
  } catch (error) { if (!handleError(error, res)) throw error; }
}));

router.post('/:assignmentId/returns/request', run(async (req, res) => {
  const parsed = itemIdsInput.safeParse(req.body);
  if (invalidPayload(res, parsed)) return;
  if (!unique(parsed.data.itemIds)) { fail(res, 400, 'INVALID_INPUT', 'Duplicate item'); return; }
  const actor = principal(res);
  try {
    await serializable(async tx => {
      const assignment = await load(tx, req.params.assignmentId);
      if(!await canManageDepartmentAssignment(tx,actor,assignment.id))throw Error('FORBIDDEN');
      if (!manages(actor, assignment.branchId) && assignment.recipientId !== actor.userId) throw Error('FORBIDDEN');
      for (const id of parsed.data.itemIds) {
        const item = assignment.items.find(x => x.id === id);
        if (!item || !(['ACCEPTED', 'ISSUE_REPORTED'] as AssignmentItemStatus[]).includes(item.status)) throw Error('INVALID_ITEM');
        if(await tx.maintenanceIncident.count({where:{resourceId:item.resourceId,status:{in:['Open','In progress','Resolved']}}}))throw Error('INVALID_ITEM');
        const result = await tx.assignmentItem.updateMany({
          where: { id: item.id, status: item.status }, data: { status: 'RETURN_REQUESTED', returnRequestedAt: new Date() }
        });
        if (result.count !== 1) throw Error('INVALID_ITEM');
        await event(tx, assignment.id, actor, 'RETURN_REQUESTED', id, { resourceId: item.resourceId });
      }
    });
    res.json({ ok: true });
  } catch (error) { if (!handleError(error, res)) throw error; }
}));

router.post('/:assignmentId/returns/verify', run(async (req, res) => {
  const parsed = verifyInput.safeParse(req.body);
  if (invalidPayload(res, parsed)) return;
  if (!unique(parsed.data.items.map(x => x.itemId))) { fail(res, 400, 'INVALID_INPUT', 'Duplicate item'); return; }
  const actor = principal(res);
  try {
    await serializable(async tx => {
      const assignment = await load(tx, req.params.assignmentId);
      if(!await canManageDepartmentAssignment(tx,actor,assignment.id))throw Error('FORBIDDEN');
      if (!manages(actor, assignment.branchId)) throw Error('FORBIDDEN');
      for (const entry of parsed.data.items) {
        const item = assignment.items.find(x => x.id === entry.itemId);
        if (!item || item.status !== 'RETURN_REQUESTED') throw Error('INVALID_ITEM');
        const changed = await tx.assignmentItem.updateMany({ where: { id: item.id, status: 'RETURN_REQUESTED' },
          data: { status: 'RETURNED', returnedAt: new Date(), returnCondition: entry.condition } });
        if (changed.count !== 1) throw Error('INVALID_ITEM');
        const resourceChanged = await tx.resource.updateMany({ where: { id: item.resourceId, status: 'ASSIGNED' },
          data: { status: 'AVAILABLE', condition: entry.condition } });
        if (resourceChanged.count !== 1) throw Error('INVALID_ITEM');
        await resourceEvent(tx, item.resource, actor, 'ASSIGNMENT_RETURNED', 'AVAILABLE', entry.condition);
        await event(tx, assignment.id, actor, 'RETURN_VERIFIED', item.id,
          { resourceId: item.resourceId, condition: entry.condition });
      }
    });
    res.json({ ok: true });
  } catch (error) { if (!handleError(error, res)) throw error; }
}));

// Direct employee-to-employee transfer preserves the original custodian until the
// new recipient accepts. An unconfirmed transfer can be cancelled safely.
router.post('/:assignmentId/transfers', run(async (req, res) => {
  const parsed = transferInput.safeParse(req.body);
  if (invalidPayload(res, parsed)) return;
  if (!unique(parsed.data.itemIds)) { fail(res, 400, 'INVALID_INPUT', 'Duplicate item'); return; }
  const actor = principal(res);
  try {
    const dueAt = asDate(parsed.data.dueAt);
    const result = await serializable(async tx => {
      const source = await load(tx, req.params.assignmentId);
      if(!await canManageDepartmentAssignment(tx,actor,source.id))throw Error('FORBIDDEN');
      if (!manages(actor, source.branchId) && source.recipientId !== actor.userId) throw Error('FORBIDDEN');
      if (source.recipientId === parsed.data.recipientId) throw Error('SAME_RECIPIENT');
      const recipient = await tx.user.findUnique({ where: { id: parsed.data.recipientId } });
      if (!recipient?.active || recipient.branchId !== source.branchId || !departmentMatches(actor,recipient.departmentId)) throw Error('INVALID_RECIPIENT');
      const selected = parsed.data.itemIds.map(id => source.items.find(x => x.id === id));
      if (selected.some(x => !x || x.status !== 'ACCEPTED' || x.resource.departmentId!==recipient.departmentId)) throw Error('INVALID_ITEM');
      checkIssueCondition(selected.map(item=>item!.resource),parsed.data.notes);
      for (const item of selected) {
        if(await tx.maintenanceIncident.count({where:{resourceId:item!.resourceId,status:{in:['Open','In progress','Resolved']}}}))throw Error('INVALID_ITEM');
        const changed = await tx.assignmentItem.updateMany({
          where: { id: item!.id, status: 'ACCEPTED' }, data: { status: 'TRANSFER_PENDING' }
        });
        if (changed.count !== 1) throw Error('INVALID_ITEM');
      }
      const newAssignment = await tx.assignment.create({ data: {
        code: await nextCode(tx), kind: 'EMPLOYEE_TRANSFER', branchId: source.branchId,
        recipientId: recipient.id, issuedById: actor.userId, dueAt, notes: parsed.data.notes,
        items: { create: selected.map(item => ({
          resourceId: item!.resourceId, conditionOnIssue: item!.resource.condition,
          sourceItemId: item!.id
        })) }
      } });
      await event(tx, source.id, actor, 'TRANSFER_STARTED', null,
        { targetAssignmentId: newAssignment.id, recipientId: recipient.id });
      await event(tx, newAssignment.id, actor, 'CREATED', null,
        { sourceAssignmentId: source.id, assetIds: selected.map(x => x!.resourceId) });
      return newAssignment;
    });
    res.status(201).json({ id: result.id, code: result.code });
  } catch (error) { if (!handleError(error, res)) throw error; }
}));

router.post('/:assignmentId/transfers/cancel', run(async (req, res) => {
  const actor = principal(res);
  try {
    await serializable(async tx => {
      const transfer = await load(tx, req.params.assignmentId);
      if(!await canManageDepartmentAssignment(tx,actor,transfer.id))throw Error('FORBIDDEN');
      if (transfer.kind !== AssignmentKind.EMPLOYEE_TRANSFER) throw Error('INVALID_ITEM');
      const source = await tx.assignmentItem.findFirst({
        where: { id: transfer.items[0]?.sourceItemId ?? '' },
        select: { assignment: { select: { recipientId: true } } }
      });
      if (!manages(actor, transfer.branchId) && actor.userId !== transfer.recipientId &&
          actor.userId !== source?.assignment.recipientId) throw Error('FORBIDDEN');
      if (transfer.items.some(item => !(['PENDING', 'ISSUE_REPORTED'] as AssignmentItemStatus[]).includes(item.status)))
        throw Error('INVALID_ITEM');
      for (const item of transfer.items) {
        const changed = await tx.assignmentItem.updateMany({ where: { id: item.id, status: item.status },
          data: { status: 'CANCELLED' } });
        const restored = item.sourceItemId ? await tx.assignmentItem.updateMany({
          where: { id: item.sourceItemId, status: 'TRANSFER_PENDING' }, data: { status: 'ACCEPTED' }
        }) : null;
        if (changed.count !== 1 || restored?.count !== 1) throw Error('INVALID_ITEM');
      }
      await event(tx, transfer.id, actor, 'TRANSFER_CANCELLED');
    });
    res.json({ ok: true });
  } catch (error) { if (!handleError(error, res)) throw error; }
}));

export default router;
