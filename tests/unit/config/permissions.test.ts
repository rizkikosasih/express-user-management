import { Role } from '../../../src/generated/prisma/client';
import { describe, expect, it } from 'vitest';
import { hasPermission, Permission, ROLE_PERMISSIONS } from '../../../src/config/permissions';

const ALL_PERMISSIONS: Permission[] = [
  'users:list',
  'users:summary',
  'users:export',
  'users:read:any',
  'users:read:own',
  'users:create',
  'users:edit:any',
  'users:edit:own',
  'users:edit:role',
  'users:password:any',
  'users:password:own',
  'users:delete:any',
  'users:restore:any'
];

const USER_ALLOWED_PERMISSIONS = new Set<Permission>([
  'users:read:own',
  'users:edit:own',
  'users:password:own'
]);

describe('config/permissions', () => {
  it('grants every FGAC permission to admin role', () => {
    expect(ROLE_PERMISSIONS[Role.admin].size).toBe(ALL_PERMISSIONS.length);

    for (const permission of ALL_PERMISSIONS) {
      expect(hasPermission(Role.admin, permission)).toBe(true);
    }
  });

  it('restricts user role exclusively to own profile and own password permissions', () => {
    expect(ROLE_PERMISSIONS[Role.user].size).toBe(USER_ALLOWED_PERMISSIONS.size);

    for (const permission of ALL_PERMISSIONS) {
      const expected = USER_ALLOWED_PERMISSIONS.has(permission);
      expect(hasPermission(Role.user, permission)).toBe(expected);
    }
  });
});
