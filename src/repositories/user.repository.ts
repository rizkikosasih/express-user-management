import { Prisma, PrismaClient, Role } from '@prisma/client';
import {
  AuthUserRecord,
  PublicUser,
  RoleSummaryItem,
  SortDirection,
  UserListFilter,
  UserListQuery,
  UserSortField
} from '../types/user.type';

export const PUBLIC_USER_SELECT = {
  id: true,
  username: true,
  name: true,
  role: true,
  created_by: true,
  updated_by: true,
  created_at: true,
  updated_at: true,
  deleted_at: true
} as const;

const SORT_FIELD_MAP: Record<
  UserSortField,
  (dir: SortDirection) => Prisma.usersOrderByWithRelationInput[]
> = {
  id: (dir) => [{ id: dir }],
  username: (dir) => [{ username: dir }, { id: dir }],
  name: (dir) => [{ name: dir }, { id: dir }],
  role: (dir) => [{ role: dir }, { id: dir }],
  created_at: (dir) => [{ created_at: dir }, { id: dir }],
  updated_at: (dir) => [{ updated_at: dir }, { id: dir }]
};

function buildWhere(filter: UserListFilter): Prisma.usersWhereInput {
  const where: Prisma.usersWhereInput = {};

  if (filter.status === 'deleted') {
    where.deleted_at = { not: null };
  } else if (filter.status !== 'all') {
    where.deleted_at = null;
  }

  if (filter.role) {
    where.role = filter.role;
  }

  if (filter.q) {
    where.OR = [{ username: { contains: filter.q } }, { name: { contains: filter.q } }];
  }

  if (filter.createdFrom || filter.createdTo) {
    where.created_at = {
      ...(filter.createdFrom ? { gte: filter.createdFrom } : {}),
      ...(filter.createdTo ? { lte: filter.createdTo } : {})
    };
  }

  return where;
}

function parseRoleValue(raw: unknown): Role | null {
  if (raw === Role.admin || raw === Role.user) {
    return raw;
  }
  return null;
}

export class UserRepository {
  constructor(private readonly prisma: PrismaClient) {}

  async findAuthByUsername(username: string): Promise<AuthUserRecord | null> {
    return this.prisma.users.findFirst({
      where: { username, deleted_at: null },
      select: {
        ...PUBLIC_USER_SELECT,
        password_hash: true
      }
    });
  }

  async findPasswordHashById(id: number): Promise<string | null> {
    const record = await this.prisma.users.findFirst({
      where: { id, deleted_at: null },
      select: { password_hash: true }
    });
    return record?.password_hash ?? null;
  }

  async findActiveById(id: number, tx?: Prisma.TransactionClient): Promise<PublicUser | null> {
    const client = tx ?? this.prisma;
    return client.users.findFirst({
      where: { id, deleted_at: null },
      select: PUBLIC_USER_SELECT
    });
  }

  async findByIdIncludingDeleted(
    id: number,
    tx?: Prisma.TransactionClient
  ): Promise<PublicUser | null> {
    const client = tx ?? this.prisma;
    return client.users.findFirst({
      where: { id },
      select: PUBLIC_USER_SELECT
    });
  }

  async existsByUsername(
    username: string,
    excludeId?: number,
    tx?: Prisma.TransactionClient
  ): Promise<boolean> {
    const client = tx ?? this.prisma;
    const existing = await client.users.findFirst({
      where: {
        username,
        ...(excludeId !== undefined ? { id: { not: excludeId } } : {})
      },
      select: { id: true }
    });
    return existing !== null;
  }

  async findPaginated(query: UserListQuery): Promise<{ items: PublicUser[]; total: number }> {
    const where = buildWhere(query);
    const orderBy = SORT_FIELD_MAP[query.sortBy](query.sortDir);
    const skip = (query.page - 1) * query.limit;

    const [total, items] = await Promise.all([
      this.prisma.users.count({ where }),
      this.prisma.users.findMany({
        where,
        orderBy,
        skip,
        take: query.limit,
        select: PUBLIC_USER_SELECT
      })
    ]);

    return { items, total };
  }

  async findChunkForExport(
    filter: UserListFilter,
    sortBy: UserSortField,
    sortDir: SortDirection,
    skip: number,
    take: number
  ): Promise<PublicUser[]> {
    return this.prisma.users.findMany({
      where: buildWhere(filter),
      orderBy: SORT_FIELD_MAP[sortBy](sortDir),
      skip,
      take,
      select: PUBLIC_USER_SELECT
    });
  }

  async create(
    data: {
      name: string;
      username: string;
      password_hash: string;
      role: Role;
      created_by: number;
    },
    tx?: Prisma.TransactionClient
  ): Promise<PublicUser> {
    const client = tx ?? this.prisma;
    return client.users.create({
      data,
      select: PUBLIC_USER_SELECT
    });
  }

  async modify(
    id: number,
    data: {
      name?: string;
      username?: string;
      role?: Role;
      updated_by: number;
    },
    tx?: Prisma.TransactionClient
  ): Promise<PublicUser> {
    const client = tx ?? this.prisma;
    return client.users.update({
      where: { id },
      data,
      select: PUBLIC_USER_SELECT
    });
  }

  async modifyPassword(
    id: number,
    passwordHash: string,
    updatedBy: number,
    tx?: Prisma.TransactionClient
  ): Promise<void> {
    const client = tx ?? this.prisma;
    await client.users.update({
      where: { id },
      data: {
        password_hash: passwordHash,
        updated_by: updatedBy
      }
    });
  }

  async softDelete(
    id: number,
    updatedBy: number,
    tx?: Prisma.TransactionClient
  ): Promise<PublicUser> {
    const client = tx ?? this.prisma;
    return client.users.update({
      where: { id },
      data: {
        deleted_at: new Date(),
        updated_by: updatedBy
      },
      select: PUBLIC_USER_SELECT
    });
  }

  async restore(id: number, updatedBy: number, tx?: Prisma.TransactionClient): Promise<PublicUser> {
    const client = tx ?? this.prisma;
    return client.users.update({
      where: { id },
      data: {
        deleted_at: null,
        updated_by: updatedBy
      },
      select: PUBLIC_USER_SELECT
    });
  }

  async countActiveUsersByRole(): Promise<RoleSummaryItem[]> {
    const rawResult = await this.prisma.$queryRaw<Array<Record<string, unknown>>>`
      CALL sp_count_active_users_by_role()
    `;

    const firstElement = rawResult[0];
    const rows: Array<Record<string, unknown>> = Array.isArray(firstElement)
      ? (firstElement as Array<Record<string, unknown>>)
      : rawResult;

    const totals = new Map<Role, number>([
      [Role.admin, 0],
      [Role.user, 0]
    ]);

    for (const row of rows) {
      const role = parseRoleValue(row.role ?? row.f0);
      if (role) {
        const rawTotal = row.total ?? row.f1 ?? 0;
        totals.set(role, Number(rawTotal));
      }
    }

    return [
      { role: Role.admin, total: totals.get(Role.admin) ?? 0 },
      { role: Role.user, total: totals.get(Role.user) ?? 0 }
    ];
  }
}
