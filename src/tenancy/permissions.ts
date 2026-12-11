export const ROLES = ['owner', 'admin', 'member', 'viewer'] as const;
export type Role = (typeof ROLES)[number];

export const PERMISSIONS = [
  'tenant:read',
  'tenant:update',
  'projects:read',
  'projects:write',
  'projects:delete',
  'members:read',
  'members:manage',
  'audit:read',
  'billing:read',
  'billing:manage',
] as const;
export type Permission = (typeof PERMISSIONS)[number];

const VIEWER: Permission[] = ['tenant:read', 'projects:read', 'members:read'];
const MEMBER: Permission[] = [...VIEWER, 'projects:write'];
const ADMIN: Permission[] = [
  ...MEMBER,
  'tenant:update',
  'projects:delete',
  'members:manage',
  'audit:read',
  'billing:read',
];
const OWNER: Permission[] = [...ADMIN, 'billing:manage'];

export const ROLE_PERMISSIONS: Record<Role, ReadonlySet<Permission>> = {
  owner: new Set(OWNER),
  admin: new Set(ADMIN),
  member: new Set(MEMBER),
  viewer: new Set(VIEWER),
};

export function can(role: Role, permission: Permission): boolean {
  return ROLE_PERMISSIONS[role].has(permission);
}

/**
 * Who may put a member into (or take a member out of) a role.
 * Only an owner can grant owner or touch another owner; admins manage everyone else.
 */
export function canAssignRole(actor: Role, target: Role): boolean {
  if (actor === 'owner') return true;
  if (actor === 'admin') return target !== 'owner';
  return false;
}
