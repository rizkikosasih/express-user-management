import crypto from 'crypto';
import { Readable } from 'stream';
import { PrismaClient, Role } from '../generated/prisma/client';
import { hasPermission } from '../config/permissions';
import { AuthRepository } from '../repositories/auth.repository';
import { UserRepository } from '../repositories/user.repository';
import { AuthenticatedUser } from '../types/auth.type';
import {
  CreateUserInput,
  PaginatedUsersResult,
  PaginationMeta,
  PatchUserInput,
  PublicUser,
  ReplaceUserInput,
  RoleSummaryItem,
  UserExportQuery,
  UserListQuery
} from '../types/user.type';
import { createUsersCsvStream } from '../utils/csv';
import {
  ConflictError,
  ForbiddenError,
  NotFoundError,
  UnauthorizedError,
  ValidationError
} from '../utils/errors';
import { hashPassword, verifyPassword } from '../utils/hash';
import { AppRedisClient } from '../utils/redis';
import { AuditService } from './audit.service';

export const USER_CACHE_TTL_SECONDS = 60;
export const USERS_LIST_VERSION_KEY = 'users:list:version';
export const USERS_DETAIL_KEY_PREFIX = 'users:detail:';
export const EXPORT_CHUNK_SIZE = 500;

interface SerializedPublicUser {
  id: number;
  username: string;
  name: string;
  role: Role;
  created_by: number | null;
  updated_by: number | null;
  created_at: string;
  updated_at: string;
  deleted_at: string | null;
}

interface SerializedPaginatedUsers {
  data: SerializedPublicUser[];
  meta: PaginationMeta;
}

interface ModifyUserPayload {
  name?: string;
  username?: string;
  role?: Role;
  updated_by: number;
}

function revivePublicUser(raw: SerializedPublicUser): PublicUser {
  return {
    id: raw.id,
    username: raw.username,
    name: raw.name,
    role: raw.role,
    created_by: raw.created_by,
    updated_by: raw.updated_by,
    created_at: new Date(raw.created_at),
    updated_at: new Date(raw.updated_at),
    deleted_at: raw.deleted_at ? new Date(raw.deleted_at) : null
  };
}

function hashListQuery(query: UserListQuery): string {
  const canonical = JSON.stringify({
    page: query.page,
    limit: query.limit,
    q: query.q ?? null,
    role: query.role ?? null,
    status: query.status ?? 'active',
    createdFrom: query.createdFrom ? query.createdFrom.toISOString() : null,
    createdTo: query.createdTo ? query.createdTo.toISOString() : null,
    sortBy: query.sortBy,
    sortDir: query.sortDir
  });
  return crypto.createHash('sha256').update(canonical).digest('hex');
}

export class UserService {
  constructor(
    private readonly prisma: PrismaClient,
    private readonly userRepository: UserRepository,
    private readonly auditService: AuditService,
    private readonly redis: AppRedisClient,
    private readonly authRepository: Pick<AuthRepository, 'revokeUserSessions'>,
    private readonly bcryptRounds?: number
  ) {}

  private detailCacheKey(id: number): string {
    return `${USERS_DETAIL_KEY_PREFIX}${id}`;
  }

  private async invalidateCache(userId?: number): Promise<void> {
    const tasks: Array<Promise<unknown>> = [this.redis.incr(USERS_LIST_VERSION_KEY)];
    if (userId !== undefined) {
      tasks.push(this.redis.del(this.detailCacheKey(userId)));
    }
    await Promise.all(tasks);
  }

  private async buildListCacheKey(query: UserListQuery): Promise<string> {
    const version = (await this.redis.get(USERS_LIST_VERSION_KEY)) ?? '0';
    return `users:list:v${version}:${hashListQuery(query)}`;
  }

  async listUsers(query: UserListQuery): Promise<PaginatedUsersResult> {
    const cacheKey = await this.buildListCacheKey(query);
    const cached = await this.redis.get(cacheKey);
    if (cached) {
      try {
        const parsed = JSON.parse(cached) as SerializedPaginatedUsers;
        return {
          data: parsed.data.map(revivePublicUser),
          meta: parsed.meta
        };
      } catch {
        await this.redis.del(cacheKey);
      }
    }

    const { items, total } = await this.userRepository.findPaginated(query);
    const result: PaginatedUsersResult = {
      data: items,
      meta: {
        totalData: total,
        totalPage: total === 0 ? 0 : Math.ceil(total / query.limit),
        currentPage: query.page,
        perPage: query.limit
      }
    };

    await this.redis.set(cacheKey, JSON.stringify(result), { EX: USER_CACHE_TTL_SECONDS });
    return result;
  }

  async getUserById(id: number): Promise<PublicUser> {
    const cacheKey = this.detailCacheKey(id);
    const cached = await this.redis.get(cacheKey);
    if (cached) {
      try {
        return revivePublicUser(JSON.parse(cached) as SerializedPublicUser);
      } catch {
        await this.redis.del(cacheKey);
      }
    }

    const user = await this.userRepository.findActiveById(id);
    if (!user) {
      throw new NotFoundError();
    }

    await this.redis.set(cacheKey, JSON.stringify(user), { EX: USER_CACHE_TTL_SECONDS });
    return user;
  }

  private async verifyDeleteConfirmation(actorId: number, confirmPassword: string): Promise<void> {
    const actorPasswordHash = await this.userRepository.findPasswordHashById(actorId);
    if (!actorPasswordHash) {
      throw new UnauthorizedError();
    }

    const matched = await verifyPassword(confirmPassword, actorPasswordHash);
    if (!matched) {
      throw new ValidationError({
        confirm_password: 'Kata sandi konfirmasi tidak cocok'
      });
    }
  }

  async createUser(actor: AuthenticatedUser, input: CreateUserInput): Promise<PublicUser> {
    if (await this.userRepository.existsByUsername(input.username)) {
      throw new ConflictError();
    }

    const passwordHash = await hashPassword(input.password, this.bcryptRounds);
    const created = await this.prisma.$transaction(async (tx) => {
      const user = await this.userRepository.create(
        {
          name: input.name,
          username: input.username,
          password_hash: passwordHash,
          role: input.role,
          created_by: actor.id
        },
        tx
      );
      await this.auditService.record(
        {
          actorId: actor.id,
          entity: 'users',
          entityId: user.id,
          action: 'CREATE',
          before: null,
          after: user
        },
        tx
      );
      return user;
    });

    await this.invalidateCache(created.id);
    return created;
  }

  private async ensureUsernameAvailable(
    nextUsername: string | undefined,
    currentUsername: string,
    targetId: number
  ): Promise<void> {
    if (nextUsername === undefined || nextUsername === currentUsername) {
      return;
    }
    const exists = await this.userRepository.existsByUsername(nextUsername, targetId);
    if (exists) {
      throw new ConflictError();
    }
  }

  private async executeModify(
    actorId: number,
    targetId: number,
    existing: PublicUser,
    payload: ModifyUserPayload
  ): Promise<PublicUser> {
    const modified = await this.prisma.$transaction(async (tx) => {
      const user = await this.userRepository.modify(targetId, payload, tx);
      await this.auditService.record(
        {
          actorId,
          entity: 'users',
          entityId: user.id,
          action: 'UPDATE',
          before: existing,
          after: user
        },
        tx
      );
      return user;
    });

    await this.invalidateCache(targetId);
    return modified;
  }

  async replaceUser(
    actor: AuthenticatedUser,
    targetId: number,
    input: ReplaceUserInput
  ): Promise<PublicUser> {
    const existing = await this.userRepository.findActiveById(targetId);
    if (!existing) {
      throw new NotFoundError();
    }

    if (!hasPermission(actor.role, 'users:edit:role') && input.role !== existing.role) {
      throw new ForbiddenError();
    }

    await this.ensureUsernameAvailable(input.username, existing.username, targetId);

    return this.executeModify(actor.id, targetId, existing, {
      name: input.name,
      username: input.username,
      role: input.role,
      updated_by: actor.id
    });
  }

  async patchUser(
    actor: AuthenticatedUser,
    targetId: number,
    input: PatchUserInput
  ): Promise<PublicUser> {
    const existing = await this.userRepository.findActiveById(targetId);
    if (!existing) {
      throw new NotFoundError();
    }

    if (input.role !== undefined && !hasPermission(actor.role, 'users:edit:role')) {
      throw new ForbiddenError();
    }

    await this.ensureUsernameAvailable(input.username, existing.username, targetId);

    const payload: ModifyUserPayload = { updated_by: actor.id };
    if (input.name !== undefined) {
      payload.name = input.name;
    }
    if (input.username !== undefined) {
      payload.username = input.username;
    }
    if (input.role !== undefined) {
      payload.role = input.role;
    }

    return this.executeModify(actor.id, targetId, existing, payload);
  }

  async changePassword(
    actor: AuthenticatedUser,
    targetId: number,
    newPassword: string
  ): Promise<void> {
    const existing = await this.userRepository.findActiveById(targetId);
    if (!existing) {
      throw new NotFoundError();
    }

    const passwordHash = await hashPassword(newPassword, this.bcryptRounds);
    await this.prisma.$transaction(async (tx) => {
      await this.userRepository.modifyPassword(targetId, passwordHash, actor.id, tx);
      await this.auditService.record(
        {
          actorId: actor.id,
          entity: 'users',
          entityId: targetId,
          action: 'UPDATE_PASSWORD',
          before: null,
          after: { passwordChanged: true }
        },
        tx
      );
      await this.authRepository.revokeUserSessions(
        targetId,
        actor.id === targetId ? actor.familyId : undefined
      );
    });

    await this.invalidateCache(targetId);
  }

  async deleteUser(
    actor: AuthenticatedUser,
    targetId: number,
    confirmPassword: string
  ): Promise<void> {
    if (actor.id === targetId) {
      throw new ForbiddenError();
    }

    await this.verifyDeleteConfirmation(actor.id, confirmPassword);

    const existing = await this.userRepository.findActiveById(targetId);
    if (!existing) {
      throw new NotFoundError();
    }

    await this.prisma.$transaction(async (tx) => {
      const deleted = await this.userRepository.softDelete(targetId, actor.id, tx);
      await this.auditService.record(
        {
          actorId: actor.id,
          entity: 'users',
          entityId: targetId,
          action: 'DELETE',
          before: existing,
          after: deleted
        },
        tx
      );
      await this.authRepository.revokeUserSessions(targetId);
    });

    await this.invalidateCache(targetId);
  }

  async restoreUser(actor: AuthenticatedUser, targetId: number): Promise<PublicUser> {
    const existing = await this.userRepository.findByIdIncludingDeleted(targetId);
    if (!existing) {
      throw new NotFoundError();
    }
    if (existing.deleted_at === null) {
      throw new ConflictError('Pengguna sudah dalam status aktif');
    }

    const restored = await this.prisma.$transaction(async (tx) => {
      const user = await this.userRepository.restore(targetId, actor.id, tx);
      await this.auditService.record(
        {
          actorId: actor.id,
          entity: 'users',
          entityId: targetId,
          action: 'RESTORE',
          before: existing,
          after: user
        },
        tx
      );
      return user;
    });

    await this.invalidateCache(targetId);
    return restored;
  }

  private async *fetchExportChunks(
    query: UserExportQuery
  ): AsyncGenerator<PublicUser[], void, unknown> {
    let skip = 0;
    for (;;) {
      const chunk = await this.userRepository.findChunkForExport(
        query,
        query.sortBy,
        query.sortDir,
        skip,
        EXPORT_CHUNK_SIZE
      );
      if (chunk.length === 0) {
        break;
      }
      yield chunk;
      if (chunk.length < EXPORT_CHUNK_SIZE) {
        break;
      }
      skip += EXPORT_CHUNK_SIZE;
    }
  }

  exportUsersCsv(query: UserExportQuery): Readable {
    return createUsersCsvStream(this.fetchExportChunks(query));
  }

  async getActiveUsersSummary(): Promise<RoleSummaryItem[]> {
    return this.userRepository.countActiveUsersByRole();
  }
}
