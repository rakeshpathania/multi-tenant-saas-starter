import { can, canAssignRole, PERMISSIONS, ROLE_PERMISSIONS, ROLES } from '../../src/tenancy/permissions';

describe('role permissions', () => {
  it('gives the owner every permission', () => {
    for (const p of PERMISSIONS) expect(can('owner', p)).toBe(true);
  });

  it('nests roles: each role has everything the role below it has', () => {
    const order = ['viewer', 'member', 'admin', 'owner'] as const;
    for (let i = 1; i < order.length; i++) {
      for (const p of ROLE_PERMISSIONS[order[i - 1]]) expect(can(order[i], p)).toBe(true);
    }
  });

  it('keeps billing changes with the owner', () => {
    expect(can('admin', 'billing:manage')).toBe(false);
    expect(can('admin', 'billing:read')).toBe(true);
  });

  it('lets viewers read but not write', () => {
    expect(can('viewer', 'projects:read')).toBe(true);
    expect(can('viewer', 'projects:write')).toBe(false);
    expect(can('member', 'projects:delete')).toBe(false);
    expect(can('member', 'audit:read')).toBe(false);
  });

  it('only lets an owner grant or change the owner role', () => {
    expect(canAssignRole('owner', 'owner')).toBe(true);
    expect(canAssignRole('admin', 'owner')).toBe(false);
    expect(canAssignRole('admin', 'admin')).toBe(true);
    for (const r of ROLES) {
      expect(canAssignRole('member', r)).toBe(false);
      expect(canAssignRole('viewer', r)).toBe(false);
    }
  });
});
