import { Role } from '../generated/prisma/client';

export type Permission =
  | 'users:list'
  | 'users:summary'
  | 'users:export'
  | 'users:read:any'
  | 'users:read:own'
  | 'users:create'
  | 'users:edit:any'
  | 'users:edit:own'
  | 'users:edit:role'
  | 'users:password:any'
  | 'users:password:own'
  | 'users:delete:any'
  | 'users:restore:any';

export const ROLE_PERMISSIONS: Record<Role, ReadonlySet<Permission>> = {
  admin: new Set<Permission>([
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
  ]),
  user: new Set<Permission>(['users:read:own', 'users:edit:own', 'users:password:own'])
};

export function hasPermission(role: Role, permission: Permission): boolean {
  return ROLE_PERMISSIONS[role].has(permission);
}
