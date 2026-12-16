import type { PrismaClient } from '@prisma/client';

export const PERMISSIONS = {
  'assets.view': 'See assets within authorized branches',
  'approvals.request': 'Submit a branch request on behalf of the store or an employee',
  'approvals.review': 'Review assigned back-office requests',
  'approvals.configure': 'Manage versioned request types and approval routes',
  'approvals.fulfill': 'Record explicitly authorized request fulfillment',
  'assets.create': 'Register new company resources',
  'assets.edit': 'Update asset profiles and state',
  'assignments.manage': 'Assign and return resources',
  'transfers.manage': 'Initiate and approve resource movement',
  'inventory.manage': 'Run physical counts and reconcile',
  'finance.view': 'Access purchase and cost details',
  'finance.edit': 'Record payments and audited cost corrections',
  'maintenance.manage': 'Assign service and close incidents',
  'licenses.manage': 'Change seats and renewals',
  'reports.export': 'Generate audited reports',
  'audit.view': 'Read immutable business event history',
  'audit.export': 'Export authorized audit and diagnostic records',
  'security.view': 'Inspect sensitive security events',
  'users.manage': 'Create, update and disable accounts',
  'roles.manage': 'Change role permissions with authorization',
  'settings.manage': 'Manage organization-wide configuration'
} as const;

export type PermissionKey = keyof typeof PERMISSIONS;

export const BRANCH_MANAGER_PERMISSIONS: PermissionKey[] = ['assets.view', 'assignments.manage', 'transfers.manage', 'inventory.manage', 'maintenance.manage', 'approvals.request'];
const all = Object.keys(PERMISSIONS) as PermissionKey[];

// Definition protection is separate from protected administrator-account rules.
export const isRoleDefinitionProtected = (role: { key: string; protected: boolean }) =>
  role.protected || ['SYSTEM_ADMIN', 'BRANCH_MANAGER', 'DEPARTMENT_LEAD', 'EMPLOYEE'].includes(role.key);
export const isAdministrativePermission = (key: string) =>
  ['users.manage', 'roles.manage', 'settings.manage'].includes(key);
export const isSecuritySensitivePermission = (key: string) =>
  isAdministrativePermission(key) || key === 'security.view';
export const canGrantPermission = (roleKey: string, key: string) =>
  Object.prototype.hasOwnProperty.call(PERMISSIONS, key) &&
  (!isAdministrativePermission(key) || ['SYSTEM_ADMIN', 'COMPANY_ADMIN'].includes(roleKey)) &&
  (key!=='audit.export'||['SYSTEM_ADMIN','COMPANY_ADMIN','AUDITOR'].includes(roleKey)) &&
  (key!=='approvals.fulfill'||['SYSTEM_ADMIN','COMPANY_ADMIN'].includes(roleKey));
export function securityPermissionsChanged(before: readonly string[], after: readonly string[]) {
  return [...new Set([...before, ...after])].some(key =>
    isSecuritySensitivePermission(key) && before.includes(key) !== after.includes(key));
}
const roleDefinitions: { key: string; name: string; description: string; permissions: PermissionKey[]; protected?: boolean }[] = [
  { key: 'SYSTEM_ADMIN', name: 'System Administrator', description: 'Protected system-wide administrator', permissions: all, protected: true },
  { key: 'COMPANY_ADMIN', name: 'Company Administrator', description: 'Company operations and user management', permissions: all.filter(p => !['finance.view', 'finance.edit', 'audit.export', 'approvals.fulfill', 'security.view', 'roles.manage', 'settings.manage'].includes(p)) },
  { key: 'BRANCH_MANAGER', name: 'Branch Manager', description: 'One assigned branch', permissions: BRANCH_MANAGER_PERMISSIONS },
  { key: 'DEPARTMENT_LEAD', name: 'Department Lead', description: 'Operational manager of appointed office departments', permissions: BRANCH_MANAGER_PERMISSIONS },
  { key: 'ASSET_MANAGER', name: 'Asset Manager', description: 'Manage asset lifecycle operations', permissions: ['assets.view', 'assets.create', 'assets.edit', 'assignments.manage', 'transfers.manage', 'inventory.manage', 'maintenance.manage', 'licenses.manage', 'approvals.request', 'approvals.review'] },
  { key: 'EMPLOYEE', name: 'Employee', description: 'Asset-custody directory record; no application login', permissions: [] },
  { key: 'AUDITOR', name: 'Auditor', description: 'Read permitted business and security records', permissions: ['assets.view', 'audit.view', 'reports.export'] }
];

/** Initialize a new catalog; preserve existing grants except the immutable System Administrator. */
export async function seedAccessPolicy(prisma: PrismaClient) {
  await prisma.$transaction(async tx => {
  // Earlier migrations seed a partial permission catalog and the Department Lead role.
  // Initialize their defaults only before the first administrator/user exists.
  const freshCatalog = (await tx.user.count()) === 0 &&
    !(await tx.role.findUnique({ where: { key: 'SYSTEM_ADMIN' }, select: { id: true } }));
  for (const [key, description] of Object.entries(PERMISSIONS)) {
    await tx.permission.upsert({ where: { key }, update: { description }, create: { key, description } });
  }
  for (const definition of roleDefinitions) {
    const existing = await tx.role.findUnique({ where: { key: definition.key } });
    if (existing && !freshCatalog && definition.key !== 'SYSTEM_ADMIN') continue;
    const role = await tx.role.upsert({
      where: { key: definition.key }, update: {},
      create: { key: definition.key, name: definition.name, description: definition.description, protected: !!definition.protected }
    });
    const grants = await tx.permission.findMany({ where: { key: { in: definition.permissions } }, select: { id: true } });
    await tx.rolePermission.createMany({
      data: grants.map(permission => ({ roleId: role.id, permissionId: permission.id })),
      skipDuplicates: true
    });
  }
  });
}

export function canAccessBranch(roleKey: string, ownBranchId: string, requestedBranchId: string) {
  return roleKey === 'SYSTEM_ADMIN' || roleKey === 'COMPANY_ADMIN' || ownBranchId === requestedBranchId;
}
