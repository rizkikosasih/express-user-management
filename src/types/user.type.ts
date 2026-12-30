import { Role } from '../generated/prisma/client';

export interface PublicUser {
  id: number;
  username: string;
  name: string;
  role: Role;
  created_by: number | null;
  updated_by: number | null;
  created_at: Date;
  updated_at: Date;
  deleted_at: Date | null;
}

export interface AuthUserRecord extends PublicUser {
  password_hash: string;
}

export type UserSortField = 'id' | 'username' | 'name' | 'role' | 'created_at' | 'updated_at';
export type SortDirection = 'asc' | 'desc';
export type UserStatusFilter = 'active' | 'deleted' | 'all';

export interface UserListFilter {
  q?: string;
  role?: Role;
  status?: UserStatusFilter;
  createdFrom?: Date;
  createdTo?: Date;
}

export interface UserListQuery extends UserListFilter {
  page: number;
  limit: number;
  sortBy: UserSortField;
  sortDir: SortDirection;
}

export interface UserExportQuery extends UserListFilter {
  sortBy: UserSortField;
  sortDir: SortDirection;
}

export interface PaginationMeta {
  totalData: number;
  totalPage: number;
  currentPage: number;
  perPage: number;
}

export interface PaginatedUsersResult {
  data: PublicUser[];
  meta: PaginationMeta;
}

export interface RoleSummaryItem {
  role: Role;
  total: number;
}

export type AuditAction = 'CREATE' | 'UPDATE' | 'UPDATE_PASSWORD' | 'DELETE' | 'RESTORE';

export interface CreateUserInput {
  name: string;
  username: string;
  password: string;
  role: Role;
}

export interface ReplaceUserInput {
  name: string;
  username: string;
  role: Role;
}

export interface PatchUserInput {
  name?: string;
  username?: string;
  role?: Role;
}
