import { Prisma, PrismaClient, Role } from '../../../src/generated/prisma/client';
import { describe, expect, it, vi } from 'vitest';
import { AuditRepository } from '../../../src/repositories/audit.repository';
import { UserRepository } from '../../../src/repositories/user.repository';
import { AuditService, sanitizeAuditSnapshot } from '../../../src/services/audit.service';
import {
  EXPORT_CHUNK_SIZE,
  USER_CACHE_TTL_SECONDS,
  USERS_DETAIL_KEY_PREFIX,
  USERS_LIST_VERSION_KEY,
  UserService
} from '../../../src/services/user.service';
import { AuthenticatedUser } from '../../../src/types/auth.type';
import { PublicUser, UserListQuery } from '../../../src/types/user.type';
import {
  ConflictError,
  ForbiddenError,
  NotFoundError,
  UnauthorizedError,
  ValidationError
} from '../../../src/utils/errors';
import { hashPassword } from '../../../src/utils/hash';
import { AppRedisClient } from '../../../src/utils/redis';

const ADMIN_ACTOR: AuthenticatedUser = {
  id: 1,
  username: 'admin',
  role: Role.admin,
  familyId: 'fam-admin'
};
const USER_ACTOR: AuthenticatedUser = {
  id: 2,
  username: 'regular',
  role: Role.user,
  familyId: 'fam-user'
};

function buildPublicUser(overrides: Partial<PublicUser> = {}): PublicUser {
  return {
    id: 2,
    username: 'regular',
    name: 'Regular User',
    role: Role.user,
    created_by: 1,
    updated_by: null,
    created_at: new Date('2026-01-05T10:00:00.000Z'),
    updated_at: new Date('2026-01-06T12:00:00.000Z'),
    deleted_at: null,
    ...overrides
  };
}

function createServiceHarness(): {
  prisma: { $transaction: ReturnType<typeof vi.fn> };
  userRepository: {
    findPaginated: ReturnType<typeof vi.fn>;
    findActiveById: ReturnType<typeof vi.fn>;
    findByIdIncludingDeleted: ReturnType<typeof vi.fn>;
    findPasswordHashById: ReturnType<typeof vi.fn>;
    existsByUsername: ReturnType<typeof vi.fn>;
    create: ReturnType<typeof vi.fn>;
    modify: ReturnType<typeof vi.fn>;
    modifyPassword: ReturnType<typeof vi.fn>;
    softDelete: ReturnType<typeof vi.fn>;
    restore: ReturnType<typeof vi.fn>;
    findChunkForExport: ReturnType<typeof vi.fn>;
    countActiveUsersByRole: ReturnType<typeof vi.fn>;
  };
  auditRepository: { create: ReturnType<typeof vi.fn> };
  redis: {
    get: ReturnType<typeof vi.fn>;
    set: ReturnType<typeof vi.fn>;
    incr: ReturnType<typeof vi.fn>;
    del: ReturnType<typeof vi.fn>;
  };
  authRepository: { revokeUserSessions: ReturnType<typeof vi.fn> };
  service: UserService;
} {
  const txClient = {} as Prisma.TransactionClient;
  const prisma = {
    $transaction: vi.fn(async (callback: (tx: Prisma.TransactionClient) => Promise<unknown>) =>
      callback(txClient)
    )
  };
  const userRepository = {
    findPaginated: vi.fn(),
    findActiveById: vi.fn(),
    findByIdIncludingDeleted: vi.fn(),
    findPasswordHashById: vi.fn(),
    existsByUsername: vi.fn(),
    create: vi.fn(),
    modify: vi.fn(),
    modifyPassword: vi.fn().mockResolvedValue(undefined),
    softDelete: vi.fn(),
    restore: vi.fn(),
    findChunkForExport: vi.fn(),
    countActiveUsersByRole: vi.fn()
  };
  const auditRepository = {
    create: vi.fn().mockResolvedValue(undefined)
  };
  const auditService = new AuditService(auditRepository as unknown as AuditRepository);
  const redis = {
    get: vi.fn(),
    set: vi.fn().mockResolvedValue('OK'),
    incr: vi.fn().mockResolvedValue(1),
    del: vi.fn().mockResolvedValue(1)
  };
  const authRepository = { revokeUserSessions: vi.fn().mockResolvedValue(undefined) };
  const service = new UserService(
    prisma as unknown as PrismaClient,
    userRepository as unknown as UserRepository,
    auditService,
    redis as unknown as AppRedisClient,
    authRepository,
    4
  );

  return { prisma, userRepository, auditRepository, redis, authRepository, service };
}

async function readStream(stream: NodeJS.ReadableStream): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const chunk of stream) {
    chunks.push(typeof chunk === 'string' ? Buffer.from(chunk) : chunk);
  }
  return Buffer.concat(chunks).toString('utf8');
}

describe('services/audit.service and services/user.service', () => {
  describe('sanitizeAuditSnapshot', () => {
    it('strips password fields recursively, converts Dates to ISO strings, and handles arrays/primitives', () => {
      const date = new Date('2026-02-01T00:00:00.000Z');
      const result = sanitizeAuditSnapshot({
        id: 1,
        username: 'alice',
        password: 'plain-password',
        password_hash: '$2b$10$hash',
        confirm_password: 'plain-password',
        omitted: undefined,
        created_at: date,
        active: true,
        nested: [{ PASSWORD_HASH: 'secret', ok: 123, big: BigInt(99) }]
      });

      expect(result).toEqual({
        id: 1,
        username: 'alice',
        created_at: '2026-02-01T00:00:00.000Z',
        active: true,
        nested: [{ ok: 123, big: '99' }]
      });
      expect(sanitizeAuditSnapshot(null)).toBeNull();
      expect(sanitizeAuditSnapshot(undefined)).toBeNull();
    });
  });

  describe('listUsers and getUserById caching', () => {
    const query: UserListQuery = {
      page: 1,
      limit: 10,
      sortBy: 'created_at',
      sortDir: 'desc'
    };

    it('caches listUsers on miss with 60s TTL and revives Dates on cache hit', async () => {
      const { userRepository, redis, service } = createServiceHarness();
      const user = buildPublicUser();

      redis.get.mockResolvedValueOnce('3').mockResolvedValueOnce(null);
      userRepository.findPaginated.mockResolvedValueOnce({ items: [user], total: 1 });

      const missResult = await service.listUsers(query);
      expect(missResult.meta).toEqual({
        totalData: 1,
        totalPage: 1,
        currentPage: 1,
        perPage: 10
      });
      expect(redis.set).toHaveBeenCalledWith(
        expect.stringMatching(/^users:list:v3:[a-f0-9]{64}$/),
        expect.any(String),
        { EX: USER_CACHE_TTL_SECONDS }
      );

      const serialized = redis.set.mock.calls[0]?.[1] as string;
      redis.get.mockResolvedValueOnce('3').mockResolvedValueOnce(serialized);

      const hitResult = await service.listUsers(query);
      expect(userRepository.findPaginated).toHaveBeenCalledTimes(1);
      expect(hitResult.data[0]?.created_at).toBeInstanceOf(Date);
      expect(hitResult.data[0]?.updated_at).toBeInstanceOf(Date);
    });

    it('recovers from corrupted Redis cache entries on listUsers and getUserById', async () => {
      const { userRepository, redis, service } = createServiceHarness();
      const user = buildPublicUser({ id: 5, deleted_at: new Date('2026-03-01T00:00:00.000Z') });

      redis.get.mockResolvedValueOnce(null).mockResolvedValueOnce('{corrupted');
      userRepository.findPaginated.mockResolvedValueOnce({ items: [], total: 0 });
      const listRes = await service.listUsers({
        ...query,
        q: 'none',
        role: Role.user,
        createdFrom: new Date('2026-01-01T00:00:00.000Z'),
        createdTo: new Date('2026-01-02T00:00:00.000Z')
      });
      expect(listRes.meta.totalPage).toBe(0);
      expect(redis.del).toHaveBeenCalled();

      redis.get.mockResolvedValueOnce('{bad-detail-json');
      userRepository.findActiveById.mockResolvedValueOnce(user);
      const fetched = await service.getUserById(5);
      expect(fetched.id).toBe(5);
      expect(redis.set).toHaveBeenCalledWith(`${USERS_DETAIL_KEY_PREFIX}5`, JSON.stringify(user), {
        EX: USER_CACHE_TTL_SECONDS
      });

      redis.get.mockResolvedValueOnce(JSON.stringify(user));
      const cached = await service.getUserById(5);
      expect(cached.created_at).toBeInstanceOf(Date);
      expect(cached.deleted_at).toBeInstanceOf(Date);

      redis.get.mockResolvedValueOnce(null);
      userRepository.findActiveById.mockResolvedValueOnce(null);
      await expect(service.getUserById(999)).rejects.toThrow(NotFoundError);
    });
  });

  describe('createUser, replaceUser, and patchUser with FGAC and cache invalidation', () => {
    it('creates user, records CREATE audit log without password, and invalidates versioned cache', async () => {
      const { userRepository, auditRepository, redis, service } = createServiceHarness();
      const created = buildPublicUser({ id: 20, username: 'new_user', name: 'New User' });

      userRepository.existsByUsername.mockResolvedValueOnce(true);
      await expect(
        service.createUser(ADMIN_ACTOR, {
          name: 'New User',
          username: 'new_user',
          password: 'password123',
          role: Role.user
        })
      ).rejects.toThrow(ConflictError);

      userRepository.existsByUsername.mockResolvedValueOnce(false);
      userRepository.create.mockResolvedValueOnce(created);

      const res = await service.createUser(ADMIN_ACTOR, {
        name: 'New User',
        username: 'new_user',
        password: 'password123',
        role: Role.user
      });

      expect(res).toEqual(created);
      expect(auditRepository.create).toHaveBeenCalledWith(
        expect.objectContaining({
          actorId: ADMIN_ACTOR.id,
          entity: 'users',
          entityId: 20,
          action: 'CREATE',
          before: null
        }),
        expect.anything()
      );
      const afterSnapshot = auditRepository.create.mock.calls[0]?.[0]?.after as Record<
        string,
        unknown
      >;
      expect('password' in afterSnapshot).toBe(false);
      expect('password_hash' in afterSnapshot).toBe(false);
      expect(redis.incr).toHaveBeenCalledWith(USERS_LIST_VERSION_KEY);
      expect(redis.del).toHaveBeenCalledWith(`${USERS_DETAIL_KEY_PREFIX}20`);
    });

    it('enforces users:edit:role on replaceUser (PUT) and patchUser (PATCH)', async () => {
      const { userRepository, auditRepository, redis, service } = createServiceHarness();
      const existing = buildPublicUser({ id: 2, username: 'regular', role: Role.user });

      userRepository.findActiveById.mockResolvedValueOnce(null);
      await expect(
        service.replaceUser(ADMIN_ACTOR, 99, { name: 'None', username: 'none', role: Role.user })
      ).rejects.toThrow(NotFoundError);

      userRepository.findActiveById.mockResolvedValueOnce(existing);
      await expect(
        service.replaceUser(USER_ACTOR, 2, {
          name: 'Regular Edited',
          username: 'regular',
          role: Role.admin
        })
      ).rejects.toThrow(ForbiddenError);

      userRepository.findActiveById.mockResolvedValueOnce(existing);
      userRepository.existsByUsername.mockResolvedValueOnce(true);
      await expect(
        service.replaceUser(ADMIN_ACTOR, 2, {
          name: 'Regular Edited',
          username: 'taken_name',
          role: Role.admin
        })
      ).rejects.toThrow(ConflictError);

      const updatedPut = buildPublicUser({ id: 2, name: 'Regular Edited', updated_by: 2 });
      userRepository.findActiveById.mockResolvedValueOnce(existing);
      userRepository.modify.mockResolvedValueOnce(updatedPut);
      const putResult = await service.replaceUser(USER_ACTOR, 2, {
        name: 'Regular Edited',
        username: 'regular',
        role: Role.user
      });
      expect(putResult).toEqual(updatedPut);
      expect(redis.incr).toHaveBeenCalledWith(USERS_LIST_VERSION_KEY);

      userRepository.findActiveById.mockResolvedValueOnce(null);
      await expect(service.patchUser(ADMIN_ACTOR, 99, { name: 'Missing' })).rejects.toThrow(
        NotFoundError
      );

      userRepository.findActiveById.mockResolvedValueOnce(existing);
      await expect(service.patchUser(USER_ACTOR, 2, { role: Role.user })).rejects.toThrow(
        ForbiddenError
      );

      const updatedPatch = buildPublicUser({
        id: 2,
        username: 'regular_v2',
        name: 'Patched Name',
        role: Role.admin
      });
      userRepository.findActiveById.mockResolvedValueOnce(existing);
      userRepository.existsByUsername.mockResolvedValueOnce(false);
      userRepository.modify.mockResolvedValueOnce(updatedPatch);

      const patchResult = await service.patchUser(ADMIN_ACTOR, 2, {
        name: 'Patched Name',
        username: 'regular_v2',
        role: Role.admin
      });
      expect(patchResult).toEqual(updatedPatch);
      expect(auditRepository.create).toHaveBeenLastCalledWith(
        expect.objectContaining({
          actorId: ADMIN_ACTOR.id,
          action: 'UPDATE',
          entityId: 2
        }),
        expect.anything()
      );
    });
  });

  describe('changePassword and deleteUser', () => {
    it('changes password and records UPDATE_PASSWORD audit log without plaintext or hash', async () => {
      const { userRepository, auditRepository, redis, authRepository, service } =
        createServiceHarness();
      userRepository.findActiveById.mockResolvedValueOnce(null);
      await expect(service.changePassword(USER_ACTOR, 2, 'newpass123')).rejects.toThrow(
        NotFoundError
      );
      expect(authRepository.revokeUserSessions).not.toHaveBeenCalled();

      userRepository.findActiveById.mockResolvedValueOnce(buildPublicUser({ id: 2 }));
      await service.changePassword(USER_ACTOR, 2, 'newpass123');

      expect(authRepository.revokeUserSessions).toHaveBeenCalledWith(2, 'fam-user');

      expect(userRepository.modifyPassword).toHaveBeenCalledWith(
        2,
        expect.stringMatching(/^\$2[aby]\$/),
        USER_ACTOR.id,
        expect.anything()
      );
      expect(auditRepository.create).toHaveBeenCalledWith(
        {
          actorId: USER_ACTOR.id,
          entity: 'users',
          entityId: 2,
          action: 'UPDATE_PASSWORD',
          before: null,
          after: { passwordChanged: true }
        },
        expect.anything()
      );
      expect(redis.incr).toHaveBeenCalledWith(USERS_LIST_VERSION_KEY);
      expect(redis.del).toHaveBeenCalledWith(`${USERS_DETAIL_KEY_PREFIX}2`);
    });

    it('revokes every session when an admin changes another user’s password', async () => {
      const { userRepository, authRepository, service } = createServiceHarness();
      userRepository.findActiveById.mockResolvedValueOnce(buildPublicUser({ id: 2 }));

      await service.changePassword(ADMIN_ACTOR, 2, 'newpass123');

      expect(authRepository.revokeUserSessions).toHaveBeenCalledWith(2, undefined);
    });

    it('propagates session revocation failure without invalidating the cache', async () => {
      const { userRepository, redis, authRepository, service } = createServiceHarness();
      const error = new Error('Session revocation failed');
      userRepository.findActiveById.mockResolvedValueOnce(buildPublicUser({ id: 2 }));
      authRepository.revokeUserSessions.mockRejectedValueOnce(error);

      await expect(service.changePassword(USER_ACTOR, 2, 'newpass123')).rejects.toBe(error);
      expect(redis.incr).not.toHaveBeenCalled();
      expect(redis.del).not.toHaveBeenCalled();
    });

    it('rejects self-delete with 403, missing actor hash with 401, invalid confirm_password with 400, and soft-deletes validly', async () => {
      const { userRepository, auditRepository, redis, authRepository, service } =
        createServiceHarness();
      const adminHash = await hashPassword('adminSecret1', 4);

      await expect(service.deleteUser(ADMIN_ACTOR, ADMIN_ACTOR.id, 'adminSecret1')).rejects.toThrow(
        ForbiddenError
      );

      userRepository.findPasswordHashById.mockResolvedValueOnce(null);
      await expect(service.deleteUser(ADMIN_ACTOR, 2, 'adminSecret1')).rejects.toThrow(
        UnauthorizedError
      );

      userRepository.findPasswordHashById.mockResolvedValueOnce(adminHash);
      await expect(service.deleteUser(ADMIN_ACTOR, 2, 'wrongSecret1')).rejects.toThrow(
        ValidationError
      );

      userRepository.findPasswordHashById.mockResolvedValueOnce(adminHash);
      userRepository.findActiveById.mockResolvedValueOnce(null);
      await expect(service.deleteUser(ADMIN_ACTOR, 99, 'adminSecret1')).rejects.toThrow(
        NotFoundError
      );
      expect(authRepository.revokeUserSessions).not.toHaveBeenCalled();

      const target = buildPublicUser({ id: 2 });
      const softDeleted = buildPublicUser({
        id: 2,
        deleted_at: new Date('2026-04-01T00:00:00.000Z')
      });
      userRepository.findPasswordHashById.mockResolvedValueOnce(adminHash);
      userRepository.findActiveById.mockResolvedValueOnce(target);
      userRepository.softDelete.mockResolvedValueOnce(softDeleted);

      await service.deleteUser(ADMIN_ACTOR, 2, 'adminSecret1');

      expect(authRepository.revokeUserSessions).toHaveBeenCalledTimes(1);
      expect(authRepository.revokeUserSessions).toHaveBeenCalledWith(2);
      expect(userRepository.softDelete).toHaveBeenCalledWith(2, ADMIN_ACTOR.id, expect.anything());
      expect(auditRepository.create).toHaveBeenCalledWith(
        expect.objectContaining({
          actorId: ADMIN_ACTOR.id,
          entity: 'users',
          entityId: 2,
          action: 'DELETE'
        }),
        expect.anything()
      );
      expect(redis.incr).toHaveBeenCalledWith(USERS_LIST_VERSION_KEY);
      expect(redis.del).toHaveBeenCalledWith(`${USERS_DETAIL_KEY_PREFIX}2`);
    });

    it('restores soft-deleted user, records RESTORE audit log, and rejects missing or already active targets', async () => {
      const { userRepository, auditRepository, redis, service } = createServiceHarness();

      userRepository.findByIdIncludingDeleted.mockResolvedValueOnce(null);
      await expect(service.restoreUser(ADMIN_ACTOR, 999)).rejects.toThrow(NotFoundError);

      userRepository.findByIdIncludingDeleted.mockResolvedValueOnce(buildPublicUser({ id: 2 }));
      await expect(service.restoreUser(ADMIN_ACTOR, 2)).rejects.toThrow(ConflictError);

      const deletedUser = buildPublicUser({
        id: 2,
        deleted_at: new Date('2026-04-01T00:00:00.000Z')
      });
      const restoredUser = buildPublicUser({ id: 2, deleted_at: null, updated_by: ADMIN_ACTOR.id });
      userRepository.findByIdIncludingDeleted.mockResolvedValueOnce(deletedUser);
      userRepository.restore.mockResolvedValueOnce(restoredUser);

      const result = await service.restoreUser(ADMIN_ACTOR, 2);

      expect(result).toEqual(restoredUser);
      expect(userRepository.restore).toHaveBeenCalledWith(2, ADMIN_ACTOR.id, expect.anything());
      expect(auditRepository.create).toHaveBeenCalledWith(
        expect.objectContaining({
          actorId: ADMIN_ACTOR.id,
          entity: 'users',
          entityId: 2,
          action: 'RESTORE',
          before: expect.objectContaining({
            id: 2,
            deleted_at: '2026-04-01T00:00:00.000Z'
          }),
          after: expect.objectContaining({
            id: 2,
            deleted_at: null
          })
        }),
        expect.anything()
      );
      expect(redis.incr).toHaveBeenCalledWith(USERS_LIST_VERSION_KEY);
      expect(redis.del).toHaveBeenCalledWith(`${USERS_DETAIL_KEY_PREFIX}2`);
    });
  });

  describe('exportUsersCsv and getActiveUsersSummary', () => {
    it('fetches 500-row chunks until exhausted and streams CSV output', async () => {
      const { userRepository, service } = createServiceHarness();
      const fullChunk = Array.from({ length: EXPORT_CHUNK_SIZE }, (_, idx) =>
        buildPublicUser({ id: idx + 1, username: `user_${idx + 1}`, name: `User ${idx + 1}` })
      );
      const tailChunk = [buildPublicUser({ id: 501, username: '=formula', name: 'Last User' })];

      userRepository.findChunkForExport
        .mockResolvedValueOnce(fullChunk)
        .mockResolvedValueOnce(tailChunk);

      const csv = await readStream(service.exportUsersCsv({ sortBy: 'id', sortDir: 'asc' }));
      const lines = csv.trim().split('\n');

      expect(lines).toHaveLength(EXPORT_CHUNK_SIZE + 2);
      expect(lines[EXPORT_CHUNK_SIZE + 1]).toContain("'=formula");
      expect(userRepository.findChunkForExport).toHaveBeenNthCalledWith(
        1,
        { sortBy: 'id', sortDir: 'asc' },
        'id',
        'asc',
        0,
        EXPORT_CHUNK_SIZE
      );
      expect(userRepository.findChunkForExport).toHaveBeenNthCalledWith(
        2,
        { sortBy: 'id', sortDir: 'asc' },
        'id',
        'asc',
        EXPORT_CHUNK_SIZE,
        EXPORT_CHUNK_SIZE
      );

      userRepository.findChunkForExport.mockResolvedValueOnce([]);
      const emptyCsv = await readStream(service.exportUsersCsv({ sortBy: 'id', sortDir: 'asc' }));
      expect(emptyCsv).toBe('');
    });

    it('returns stored procedure summary via userRepository.countActiveUsersByRole', async () => {
      const { userRepository, service } = createServiceHarness();
      const summary = [
        { role: Role.admin, total: 1 },
        { role: Role.user, total: 5000 }
      ];
      userRepository.countActiveUsersByRole.mockResolvedValueOnce(summary);

      expect(await service.getActiveUsersSummary()).toEqual(summary);
    });
  });
});
