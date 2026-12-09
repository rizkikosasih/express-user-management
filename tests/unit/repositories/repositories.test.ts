import { Prisma, PrismaClient, Role } from '@prisma/client';
import { describe, expect, it, vi } from 'vitest';
import { AuditRepository } from '../../../src/repositories/audit.repository';
import { AuthRepository } from '../../../src/repositories/auth.repository';
import { UserRepository } from '../../../src/repositories/user.repository';
import { AppRedisClient } from '../../../src/utils/redis';

describe('repositories unit tests', () => {
  describe('AuthRepository', () => {
    it('saves, rotates, revokes sessions, and handles malformed Redis payloads', async () => {
      const exec = vi.fn().mockResolvedValue([]);
      const chain = {
        set: vi.fn().mockReturnThis(),
        del: vi.fn().mockReturnThis(),
        exec
      };
      const get = vi.fn();
      const redis = {
        multi: vi.fn(() => chain),
        get
      } as unknown as AppRedisClient;

      const repo = new AuthRepository(redis);

      await repo.saveRefreshSession('jti-1', 'fam-1', 10, 604800);
      expect(chain.set).toHaveBeenCalledWith(
        'auth:refresh:jti-1',
        JSON.stringify({ userId: 10, familyId: 'fam-1' }),
        { EX: 604800 }
      );
      expect(chain.set).toHaveBeenCalledWith('auth:family:fam-1', 'jti-1', { EX: 604800 });

      get.mockResolvedValueOnce(null);
      expect(await repo.getRefreshSession('missing')).toBeNull();

      get.mockResolvedValueOnce('{invalid-json');
      expect(await repo.getRefreshSession('corrupt')).toBeNull();

      get.mockResolvedValueOnce(JSON.stringify({ userId: 0, familyId: '' }));
      expect(await repo.getRefreshSession('invalid-shape')).toBeNull();

      get.mockResolvedValueOnce(JSON.stringify(null));
      expect(await repo.getRefreshSession('null-json')).toBeNull();

      get.mockResolvedValueOnce(JSON.stringify({ userId: 5, familyId: 'fam-5' }));
      expect(await repo.getRefreshSession('valid')).toEqual({ userId: 5, familyId: 'fam-5' });

      await repo.rotateRefreshSession('old-jti', 'new-jti', 'fam-5', 5, 604800);
      expect(chain.del).toHaveBeenCalledWith('auth:refresh:old-jti');
      expect(chain.set).toHaveBeenCalledWith(
        'auth:refresh:new-jti',
        JSON.stringify({ userId: 5, familyId: 'fam-5' }),
        { EX: 604800 }
      );

      await repo.revokeSession('new-jti', 'fam-5');
      expect(chain.del).toHaveBeenCalledWith('auth:family:fam-5');

      get.mockResolvedValueOnce('active-jti');
      await repo.revokeFamily('fam-5');
      expect(chain.del).toHaveBeenCalledWith('auth:refresh:active-jti');

      chain.del.mockClear();
      get.mockResolvedValueOnce(null);
      await repo.revokeFamily('fam-empty');
      expect(chain.del).toHaveBeenCalledTimes(1);
      expect(chain.del).toHaveBeenCalledWith('auth:family:fam-empty');
    });
  });

  describe('AuditRepository', () => {
    it('writes audit entries using prisma or transaction client with Prisma.JsonNull for null snapshots', async () => {
      const create = vi.fn().mockResolvedValue(undefined);
      const prisma = { audit_logs: { create } } as unknown as PrismaClient;
      const repo = new AuditRepository(prisma);

      await repo.create({
        actorId: 1,
        entity: 'users',
        entityId: 2,
        action: 'UPDATE_PASSWORD',
        before: null,
        after: { passwordChanged: true }
      });

      expect(create).toHaveBeenCalledWith({
        data: {
          actor_id: 1,
          entity: 'users',
          entity_id: 2,
          action: 'UPDATE_PASSWORD',
          before: Prisma.JsonNull,
          after: { passwordChanged: true }
        }
      });

      const txCreate = vi.fn().mockResolvedValue(undefined);
      const tx = { audit_logs: { create: txCreate } } as unknown as Prisma.TransactionClient;
      await repo.create(
        {
          actorId: 1,
          entity: 'users',
          entityId: 3,
          action: 'DELETE',
          before: { id: 3 },
          after: null
        },
        tx
      );
      expect(txCreate).toHaveBeenCalledWith({
        data: {
          actor_id: 1,
          entity: 'users',
          entity_id: 3,
          action: 'DELETE',
          before: { id: 3 },
          after: Prisma.JsonNull
        }
      });
    });
  });

  describe('UserRepository', () => {
    it('normalizes stored procedure positional f0/f1, nested arrays, BigInt, and missing roles', async () => {
      const queryRaw = vi.fn();
      const prisma = { $queryRaw: queryRaw } as unknown as PrismaClient;
      const repo = new UserRepository(prisma);

      queryRaw.mockResolvedValueOnce([
        { f0: 'admin', f1: BigInt(2) },
        { f0: 'user', f1: BigInt(5001) },
        { f0: 'unknown', f1: BigInt(9) }
      ]);
      expect(await repo.countActiveUsersByRole()).toEqual([
        { role: Role.admin, total: 2 },
        { role: Role.user, total: 5001 }
      ]);

      queryRaw.mockResolvedValueOnce([[{ role: 'admin', total: 3 }]]);
      expect(await repo.countActiveUsersByRole()).toEqual([
        { role: Role.admin, total: 3 },
        { role: Role.user, total: 0 }
      ]);

      queryRaw.mockResolvedValueOnce([{ f0: 'user' }]);
      expect(await repo.countActiveUsersByRole()).toEqual([
        { role: Role.admin, total: 0 },
        { role: Role.user, total: 0 }
      ]);
    });

    it('builds queries for all sort fields and filters cleanly', async () => {
      const findMany = vi.fn().mockResolvedValue([]);
      const count = vi.fn().mockResolvedValue(0);
      const findFirst = vi.fn().mockResolvedValue(null);
      const prisma = {
        users: {
          findMany,
          count,
          findFirst
        }
      } as unknown as PrismaClient;
      const repo = new UserRepository(prisma);

      const sortFields = ['id', 'username', 'name', 'role', 'created_at', 'updated_at'] as const;
      for (const sortBy of sortFields) {
        await repo.findPaginated({
          page: 1,
          limit: 10,
          q: 'alice',
          role: Role.admin,
          status: 'active',
          createdFrom: new Date('2026-01-01T00:00:00.000Z'),
          createdTo: new Date('2026-12-31T23:59:59.999Z'),
          sortBy,
          sortDir: 'asc'
        });
      }

      await repo.findPaginated({
        page: 1,
        limit: 10,
        status: 'deleted',
        sortBy: 'id',
        sortDir: 'asc'
      });
      await repo.findPaginated({
        page: 1,
        limit: 10,
        status: 'all',
        sortBy: 'id',
        sortDir: 'asc'
      });

      expect(findMany).toHaveBeenCalledTimes(sortFields.length + 2);
      expect(findMany).toHaveBeenNthCalledWith(
        sortFields.length + 1,
        expect.objectContaining({ where: { deleted_at: { not: null } } })
      );
      expect(findMany).toHaveBeenNthCalledWith(
        sortFields.length + 2,
        expect.objectContaining({ where: {} })
      );
      expect(await repo.findPasswordHashById(99)).toBeNull();
      expect(await repo.findByIdIncludingDeleted(99)).toBeNull();
      expect(await repo.existsByUsername('alice', 5)).toBe(false);
    });
  });
});
