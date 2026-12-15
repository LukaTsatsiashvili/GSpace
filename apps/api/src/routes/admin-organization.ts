import { syncDepartmentLeadRole, syncBranchManagerRole, supportsBranchManager } from '../security/organization-policy.js';
import { organizationClosureBlockers } from '../security/organization-closure.js';
import { Prisma } from '@prisma/client';
import { Router, type NextFunction, type Request, type Response } from 'express';
import { z } from 'zod';
import { db } from '../db.js';
import { principal, requireAuth, requirePermission } from '../security/auth.js';

const router = Router();
const run = (handler: (req: Request, res: Response) => Promise<void>) =>
  (req: Request, res: Response, next: NextFunction) => { handler(req, res).catch(next); };
function fail(res: Response, status: number, code: string, message: string) {
  res.status(status).json({ error: { code, message } });
}
const id = z.string().uuid();
const name = z.string().trim().min(2).max(120);
const branchFields = z.object({
  kind:z.enum(['LEGACY','OFFICE','STORE','WAREHOUSE','OTHER']).optional(), businessUnitId:id.nullable().optional(), brandId:id.nullable().optional(),
  name, city: z.string().trim().max(120), managerId: id.nullable(), active: z.boolean()
}).strict();
const createBranchFields = branchFields.extend({
  code: z.string().regex(/^[A-Z][A-Z0-9_]{2,63}$/, 'Use 3–64 uppercase letters, digits or underscores.')
});
const departmentFields = z.object({
  name, branchId: id, leadUserId: id.nullable(), active: z.boolean()
}).strict();

const branchInclude = {
  businessUnit:true, brand:true,
  manager: { select: { id: true, fullName: true } },
  _count: { select: { users: true, resources: true, departments: true } }
} satisfies Prisma.BranchInclude;
const departmentInclude = {
  branch: { select: { id: true, name: true } },
  lead: { select: { id: true, fullName: true } },
  _count: { select: { users: true,resources:true,outgoingTransfers:true,incomingTransfers:true } }
} satisfies Prisma.DepartmentInclude;
const serializeBranch = (row: Prisma.BranchGetPayload<{ include: typeof branchInclude }>) => ({
  id: row.id, code: row.code, name: row.name, city: row.city, active: row.active, kind:row.kind,businessUnitId:row.businessUnitId,brandId:row.brandId,businessUnit:row.businessUnit?.name??null,brand:row.brand?.name??null,
  manager: row.manager ? { id: row.manager.id, name: row.manager.fullName } : null,
  employees: row._count.users, assets: row._count.resources, departments: row._count.departments
});
const serializeDepartment = (row: Prisma.DepartmentGetPayload<{ include: typeof departmentInclude }>) => ({
  id: row.id, name: row.name, branchId: row.branchId, branch: row.branch.name, active: row.active,
  lead: row.lead ? { id: row.lead.id, name: row.lead.fullName } : null,
  members: row._count.users
});
const central = (role: string) => role === 'SYSTEM_ADMIN' || role === 'COMPANY_ADMIN';
function writePermission(_req: Request, res: Response, next: NextFunction) {
  if (!central(principal(res).roleKey)) {
    fail(res, 403, 'FORBIDDEN', 'Only central administrators may change organization records');
    return;
  }
  next();
}
async function validLeader(tx: Prisma.TransactionClient, userId: string | null, branchId: string) {
  if (!userId) return true;
  const user = await tx.user.findUnique({ where: { id: userId }, select: { branchId: true, active: true, role:{select:{key:true,active:true}} } });
  return !!user?.active && user.role.active && ['EMPLOYEE','BRANCH_MANAGER'].includes(user.role.key) && user.branchId === branchId;
}
async function validDepartmentLead(tx: Prisma.TransactionClient, userId: string | null, branchId: string, departmentId: string) {
  if (!userId) return true;
  return !!await tx.user.findFirst({ where: { id: userId, active: true, branchId, departmentId, role:{active:true,key:{not:'BRANCH_MANAGER'}}, branch:{OR:[{kind:'OFFICE'},{kind:'LEGACY',code:'HEAD_OFFICE'}]} }, select: { id: true } });
}
async function nameUsed(tx: Prisma.TransactionClient, kind: 'branch' | 'department',
  value: string, branchId?: string, except?: string) {
  if (kind === 'branch') return !!await tx.branch.findFirst({
    where: { name: { equals: value, mode: 'insensitive' }, ...(except ? { id: { not: except } } : {}) },
    select: { id: true }
  });
  return !!await tx.department.findFirst({
    where: { branchId: branchId!, name: { equals: value, mode: 'insensitive' },
      ...(except ? { id: { not: except } } : {}) }, select: { id: true }
  });
}
function knownError(res: Response, err: unknown, mapping: Record<string, [number, string]>, conflict: string) {
  const message = err instanceof Error ? err.message : '';
  if (message.startsWith('ORGANIZATION_IN_USE:')) { fail(res,409,'ORGANIZATION_IN_USE',message.slice('ORGANIZATION_IN_USE:'.length)); return true; }
  const found = mapping[message];
  if (found) { fail(res, found[0], message, found[1]); return true; }
  if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2034') {fail(res,409,'CONCURRENT_UPDATE','Reload and retry the change');return true;}
  if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002') {
    fail(res, 409, 'ALREADY_EXISTS', conflict); return true;
  }
  return false;
}

router.use(requireAuth, requirePermission('users.manage'));

router.get('/organization', run(async (_req, res) => {
  const actor = principal(res);
  const global = central(actor.roleKey);
  const [branches, departments, users] = await Promise.all([
    db.branch.findMany({
      where: global ? {} : { id: actor.branchId },
      include: branchInclude, orderBy: { name: 'asc' }
    }),
    db.department.findMany({
      where: global ? {} : { branchId: actor.branchId },
      include: departmentInclude, orderBy: [{ branchId: 'asc' }, { name: 'asc' }]
    }),
    db.user.findMany({
      where: global ? { active: true } : { active: true, branchId: actor.branchId },
      select: { id: true, fullName: true, email: true, branchId: true,departmentId:true,role:{select:{key:true}} },
      orderBy: { fullName: 'asc' }
    })
  ]);
  res.json({
    businessUnits:await db.businessUnit.findMany({orderBy:{name:'asc'}}),brands:await db.brand.findMany({orderBy:{name:'asc'}}),
    branches: branches.map(serializeBranch),
    departments: departments.map(serializeDepartment),
    users: users.map(user => ({
      id: user.id, name: user.fullName, email: user.email, branchId: user.branchId,departmentId:user.departmentId,roleKey:user.role.key
    }))
  });
}));

async function validateClassification(tx:Prisma.TransactionClient, data:{kind?:string;businessUnitId?:string|null;brandId?:string|null;managerId:string|null},branchId?:string){
  if(data.kind && data.kind!=='LEGACY' && !data.businessUnitId)throw Error('INVALID_CLASSIFICATION');
  if(data.kind==='STORE'&&!data.brandId)throw Error('INVALID_CLASSIFICATION');
  if(data.businessUnitId&&!await tx.businessUnit.findFirst({where:{id:data.businessUnitId,active:true}}))throw Error('INVALID_CLASSIFICATION');
  if(data.brandId&&!await tx.brand.findFirst({where:{id:data.brandId,active:true}}))throw Error('INVALID_CLASSIFICATION');
  if(data.kind==='STORE' && branchId){
    if(await tx.user.count({where:{branchId,role:{key:{notIn:['BRANCH_MANAGER','EMPLOYEE']}}}}))throw Error('STORE_ROLE_CONFLICT');
    if(data.managerId&&!await tx.user.findFirst({where:{id:data.managerId,branchId,active:true,role:{active:true,key:{in:['EMPLOYEE','BRANCH_MANAGER']}}}}))throw Error('INVALID_MANAGER');
  }
}
const groupFields=z.object({name,active:z.boolean()}).strict();
router.post('/organization/groups/:kind',writePermission,run(async(req,res)=>{
  const input=groupFields.parse(req.body);const kind=req.params.kind;
  if(!['businessUnits','brands'].includes(kind)){fail(res,404,'NOT_FOUND','Unknown organization group');return;}
  try{const row=await db.$transaction(async tx=>{
    const exists=kind==='businessUnits'?await tx.businessUnit.findFirst({where:{name:{equals:input.name,mode:'insensitive'}}}):await tx.brand.findFirst({where:{name:{equals:input.name,mode:'insensitive'}}});
    if(exists)throw Error('GROUP_EXISTS');
    const group=kind==='businessUnits'?await tx.businessUnit.create({data:input}):await tx.brand.create({data:input});
    await tx.securityAuditEvent.create({data:{action:'ADMIN_ORGANIZATION_GROUP_CREATED',success:true,actorUserId:principal(res).userId,details:JSON.stringify({kind,group})}});return group;
  },{isolationLevel:Prisma.TransactionIsolationLevel.Serializable});res.status(201).json(row);}
  catch(e){if(!knownError(res,e,{GROUP_EXISTS:[409,'Group name already exists']},'Group name already exists'))throw e;}
}));
router.patch('/organization/groups/:kind/:id',writePermission,run(async(req,res)=>{
  const input=groupFields.parse(req.body);const key=id.parse(req.params.id);const kind=req.params.kind;
  if(!['businessUnits','brands'].includes(kind)){fail(res,404,'NOT_FOUND','Unknown organization group');return;}
  try{await db.$transaction(async tx=>{
    const before=kind==='businessUnits'?await tx.businessUnit.findUnique({where:{id:key}}):await tx.brand.findUnique({where:{id:key}});
    if(!before)throw Error('GROUP_NOT_FOUND');
    const nameWhere={id:{not:key},name:{equals:input.name,mode:'insensitive' as const}};
    if(kind==='businessUnits'?await tx.businessUnit.findFirst({where:nameWhere}):await tx.brand.findFirst({where:nameWhere}))throw Error('GROUP_EXISTS');
    if(!input.active&&await tx.branch.count({where:{active:true,...(kind==='businessUnits'?{businessUnitId:key}:{brandId:key})}}))throw Error('GROUP_IN_USE');
    if(kind==='businessUnits')await tx.businessUnit.update({where:{id:key},data:input});else await tx.brand.update({where:{id:key},data:input});
    await tx.securityAuditEvent.create({data:{action:'ADMIN_ORGANIZATION_GROUP_UPDATED',success:true,actorUserId:principal(res).userId,details:JSON.stringify({kind,key,before,after:input})}});
  },{isolationLevel:Prisma.TransactionIsolationLevel.Serializable});res.json({ok:true});}
  catch(e){if(!knownError(res,e,{GROUP_NOT_FOUND:[404,'Group not found'],GROUP_EXISTS:[409,'Group name already exists'],GROUP_IN_USE:[409,'Group has active branches']},'Group name already exists'))throw e;}
}));
router.post('/organization/branches', writePermission, run(async (req, res) => {
  const input = createBranchFields.safeParse(req.body);
  if (!input.success) { fail(res, 400, 'INVALID_INPUT', 'Check branch name, code, city, manager and status'); return; }
  try {
    const branch = await db.$transaction(async tx => {
      if (await nameUsed(tx, 'branch', input.data.name)) throw Error('BRANCH_EXISTS');
      if (input.data.managerId) throw Error('MANAGER_BRANCH_MISMATCH');
      await validateClassification(tx,input.data);
      const created = await tx.branch.create({ data: input.data });
      await tx.securityAuditEvent.create({ data: {
        action: 'ADMIN_BRANCH_CREATED', success: true, actorUserId: principal(res).userId,
        details: JSON.stringify({ id: created.id, code: created.code, after: input.data })
      } });
      return created;
    },{isolationLevel:Prisma.TransactionIsolationLevel.Serializable});
    res.status(201).json({ id: branch.id });
  } catch (err) {
    if (knownError(res, err, {
      INVALID_CLASSIFICATION:[400,'Select a business unit and a brand for stores'],
      STORE_ROLE_CONFLICT:[409,'Move or change incompatible user roles before classifying as a store'],
      BRANCH_EXISTS: [409, 'A branch with this name already exists'],
      MANAGER_BRANCH_MISMATCH: [400, 'Create a branch first, then assign a manager from that branch']
    }, 'Branch code already exists')) return;
    throw err;
  }
}));

router.patch('/organization/branches/:branchId', writePermission, run(async (req, res) => {
  const key = id.safeParse(req.params.branchId), input = branchFields.safeParse(req.body);
  if (!key.success || !input.success) { fail(res, 400, 'INVALID_INPUT', 'Check branch details'); return; }
  try {
    await db.$transaction(async tx => {
      const before = await tx.branch.findUnique({ where: { id: key.data } });
      if (!before) throw Error('BRANCH_NOT_FOUND');
      if (await nameUsed(tx, 'branch', input.data.name, undefined, before.id)) throw Error('BRANCH_EXISTS');
      if(before.kind!=='LEGACY'&&input.data.kind==='LEGACY')throw Error('INVALID_CLASSIFICATION');
      await validateClassification(tx,{...before,...input.data},before.id);
      const nextKind=input.data.kind??before.kind;
      const legacyRetained=nextKind==='LEGACY'&&before.kind==='LEGACY'&&input.data.managerId===before.managerId;
      if(input.data.managerId&&(!input.data.active||(!supportsBranchManager(nextKind)&&!legacyRetained)))throw Error('MANAGER_APPOINTMENT_UNAVAILABLE');
      if (!await validLeader(tx, input.data.managerId, before.id)) throw Error('INVALID_MANAGER');
      if (before.active && !input.data.active) {
        const blockers = await organizationClosureBlockers(tx,{branchId:before.id});
        if (blockers.length) throw Error('ORGANIZATION_IN_USE:Resolve before disabling this branch: '+blockers.join(', ')+'.');
      }
      if (input.data.kind === 'STORE' && before.kind !== 'STORE' &&
          (await tx.department.count({where:{branchId:before.id,active:true}}) ||
           await tx.user.count({where:{branchId:before.id,active:true,departmentId:{not:null}}}))) throw Error('STORE_DEPARTMENTS');
      if(before.kind==='OFFICE'&&input.data.kind!==undefined&&input.data.kind!=='OFFICE'&&await tx.inventoryLocation.count({where:{branchId:before.id,departmentId:{not:null}}}))throw Error('BRANCH_IN_USE');
      await tx.branch.update({ where: { id: before.id }, data: input.data });
      if(before.managerId!==input.data.managerId || nextKind!==before.kind || before.active!==input.data.active){
        await syncBranchManagerRole(tx,before.managerId,principal(res).userId);
        if(input.data.managerId!==before.managerId)await syncBranchManagerRole(tx,input.data.managerId,principal(res).userId);
      }
      if(!input.data.active || (input.data.kind!==undefined&&input.data.kind!==before.kind)){
        await tx.accountInvitation.updateMany({where:{user:{branchId:before.id},usedAt:null},data:{usedAt:new Date()}});
        await tx.session.updateMany({where:{user:{branchId:before.id},revokedAt:null},data:{revokedAt:new Date()}});
      }
      if(input.data.kind!==undefined&&input.data.kind!==before.kind){const leads=await tx.department.findMany({where:{branchId:before.id,leadUserId:{not:null}},select:{leadUserId:true}});for(const lead of leads)await syncDepartmentLeadRole(tx,lead.leadUserId,principal(res).userId);}
      await tx.securityAuditEvent.create({ data: {
        action: 'ADMIN_BRANCH_UPDATED', success: true, actorUserId: principal(res).userId,
        details: JSON.stringify({
          id: before.id, code: before.code,
          before: { name: before.name, city: before.city, managerId: before.managerId, active: before.active,kind:before.kind,businessUnitId:before.businessUnitId,brandId:before.brandId },
          after: input.data
        })
      } });
    },{isolationLevel:Prisma.TransactionIsolationLevel.Serializable});
    res.json({ ok: true });
  } catch (err) {
    if (knownError(res, err, {
      BRANCH_NOT_FOUND: [404, 'Branch not found'],
      INVALID_CLASSIFICATION:[400,'Select a business unit and a brand for stores'],
      STORE_ROLE_CONFLICT:[409,'Move or change active non-manager login roles before classifying as a store'],
      BRANCH_EXISTS: [409, 'A branch with this name already exists'],
      INVALID_MANAGER: [400, 'Choose an active Employee or Branch Manager of this branch'],
      MANAGER_APPOINTMENT_UNAVAILABLE: [400, 'New branch manager appointments are available only for active stores, warehouses and other locations. Clear the existing appointment before reclassifying.'],
      STORE_DEPARTMENTS: [409, 'Resolve active departments and their memberships before classifying this branch as a store'],
      BRANCH_IN_USE: [409, 'Reconcile users, departments, resources and inventory before disabling or reclassifying this branch']
    }, 'Duplicate branch name')) return;
    throw err;
  }
}));

router.post('/organization/departments', writePermission, run(async (req, res) => {
  const input = departmentFields.safeParse(req.body);
  if (!input.success) { fail(res, 400, 'INVALID_INPUT', 'Check department name, branch, lead and status'); return; }
  try {
    const record = await db.$transaction(async tx => {
      const branch = await tx.branch.findUnique({ where: { id: input.data.branchId } });
      if (!branch?.active) throw Error('BRANCH_UNAVAILABLE');
      if (branch.kind==='STORE') throw Error('STORE_DEPARTMENTS');
      if (input.data.leadUserId) throw Error('LEAD_DEPARTMENT_NOT_CREATED');
      if (await nameUsed(tx, 'department', input.data.name, branch.id)) throw Error('DEPARTMENT_EXISTS');
      const created = await tx.department.create({ data: input.data });
      await tx.securityAuditEvent.create({ data: {
        action: 'ADMIN_DEPARTMENT_CREATED', success: true, actorUserId: principal(res).userId,
        details: JSON.stringify({ id: created.id, after: input.data })
      } });
      return created;
    },{isolationLevel:Prisma.TransactionIsolationLevel.Serializable});
    res.status(201).json({ id: record.id });
  } catch (err) {
    if (knownError(res, err, {
      BRANCH_UNAVAILABLE: [400, 'Choose an active branch'],
      STORE_DEPARTMENTS: [400, 'Stores cannot contain departments'],
      LEAD_DEPARTMENT_NOT_CREATED: [400, 'Create the department and add its employees before assigning a department lead'],
      DEPARTMENT_EXISTS: [409, 'A department with this name already exists in this branch']
    }, 'Duplicate department name')) return;
    throw err;
  }
}));

router.patch('/organization/departments/:departmentId', writePermission, run(async (req, res) => {
  const key = id.safeParse(req.params.departmentId), input = departmentFields.safeParse(req.body);
  if (!key.success || !input.success) { fail(res, 400, 'INVALID_INPUT', 'Check department details'); return; }
  try {
    await db.$transaction(async tx => {
      const before = await tx.department.findUnique({
        where: { id: key.data }, include: { _count: { select: { users: true, resources: true, outgoingTransfers: true, incomingTransfers: true, inventoryLocations: true, licenses: true } } }
      });
      if (!before) throw Error('DEPARTMENT_NOT_FOUND');
      const branch = await tx.branch.findUnique({ where: { id: input.data.branchId } });
      if (!branch || input.data.active && !branch.active) throw Error('BRANCH_UNAVAILABLE');
      if (before.branchId !== branch.id && (before._count.users||before._count.resources||before._count.outgoingTransfers||before._count.incomingTransfers||before._count.inventoryLocations||before._count.licenses)) throw Error('DEPARTMENT_IN_USE');
      if (branch.kind==='STORE' && (input.data.active || before.branchId !== branch.id)) throw Error('STORE_DEPARTMENTS');
      if (before.active && !input.data.active) {
        const blockers = await organizationClosureBlockers(tx,{departmentId:before.id});
        if (blockers.length) throw Error('ORGANIZATION_IN_USE:Resolve before disabling this department: '+blockers.join(', ')+'.');
        if (input.data.leadUserId) throw Error('INACTIVE_LEAD');
      }
      if (!await validDepartmentLead(tx, input.data.leadUserId, branch.id, before.id)) throw Error('INVALID_LEAD');
      if (await nameUsed(tx, 'department', input.data.name, branch.id, before.id)) throw Error('DEPARTMENT_EXISTS');
      await tx.department.update({ where: { id: before.id }, data: input.data });
      await syncDepartmentLeadRole(tx,before.leadUserId,principal(res).userId);
      if(input.data.leadUserId!==before.leadUserId)await syncDepartmentLeadRole(tx,input.data.leadUserId,principal(res).userId);
      await tx.securityAuditEvent.create({ data: {
        action: 'ADMIN_DEPARTMENT_UPDATED', success: true, actorUserId: principal(res).userId,
        details: JSON.stringify({
          id: before.id,
          before: { name: before.name, branchId: before.branchId, leadUserId: before.leadUserId, active: before.active },
          after: input.data
        })
      } });
    },{isolationLevel:Prisma.TransactionIsolationLevel.Serializable});
    res.json({ ok: true });
  } catch (err) {
    if (knownError(res, err, {
      DEPARTMENT_NOT_FOUND: [404, 'Department not found'],
      BRANCH_UNAVAILABLE: [400, 'Active departments require an active branch'],
      STORE_DEPARTMENTS: [400, 'Stores cannot contain active departments'],
      INACTIVE_LEAD: [400, 'Clear the department lead before disabling the department'],
      DEPARTMENT_IN_USE: [409, 'Reconcile department members, resources, transfer history, licenses and inventory before changing its branch or disabling it'],
      INVALID_LEAD: [400, 'The lead must be an active employee of this department and its primary branch'],
      DEPARTMENT_EXISTS: [409, 'A department with this name already exists in this branch']
    }, 'Duplicate department name')) return;
    throw err;
  }
}));

export default router;
