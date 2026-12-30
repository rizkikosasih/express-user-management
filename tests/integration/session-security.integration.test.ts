import { randomBytes } from 'crypto';
import { AddressInfo, connect, createServer, Socket } from 'net';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createApp } from '../../src/app';
import { Role } from '../../src/generated/prisma/client';
import { AuditRepository } from '../../src/repositories/audit.repository';
import { AuthRepository } from '../../src/repositories/auth.repository';
import { UserRepository } from '../../src/repositories/user.repository';
import { AuditService } from '../../src/services/audit.service';
import { UserService } from '../../src/services/user.service';
import { verifyAccessToken, verifyRefreshToken } from '../../src/utils/jwt';
import { createRedisClient } from '../../src/utils/redis';
import {
  createIntegrationContext,
  extractCookieValue,
  IntegrationTestContext,
  seedTestUser
} from './setup';

const PASSWORD = randomPassword();
const NEW_PASSWORD = randomPassword();

function randomPassword(): string {
  return `Aa1!${randomBytes(12).toString('hex')}`;
}

interface Session {
  accessToken: string;
  refreshToken: string;
}

describe('integration/keamanan sesi', () => {
  let ctx: IntegrationTestContext;

  beforeAll(async () => {
    ctx = await createIntegrationContext();
  });

  beforeEach(async () => {
    await ctx.resetState();
  });

  afterAll(async () => {
    await ctx.teardown();
  });

  async function seed(username: string, role: Role = Role.user): Promise<number> {
    const user = await seedTestUser(ctx.prisma, {
      username,
      name: 'Pengguna Uji',
      password: PASSWORD,
      role
    });
    return user.id;
  }

  async function login(username: string): Promise<Session> {
    const res = await request(ctx.app)
      .post('/api/v1/auth/login')
      .send({ username, password: PASSWORD });
    expect(res.status).toBe(200);
    return {
      accessToken: res.body.data.token as string,
      refreshToken: extractCookieValue(res.headers['set-cookie'], 'refresh_token') as string
    };
  }

  async function refreshStatus(refreshToken: string): Promise<number> {
    const res = await request(ctx.app)
      .post('/api/v1/auth/refresh')
      .set('Cookie', [`refresh_token=${refreshToken}`]);
    return res.status;
  }

  it('hanya meloloskan satu dari beberapa refresh serentak dengan token yang sama', async () => {
    await seed('serentak');

    for (let round = 0; round < 5; round += 1) {
      const { refreshToken } = await login('serentak');
      const { familyId } = verifyRefreshToken(refreshToken, ctx.env.JWT_REFRESH_SECRET);

      const statuses = await Promise.all(
        Array.from({ length: 5 }, () => refreshStatus(refreshToken))
      );

      expect(statuses.filter((status) => status === 200)).toHaveLength(1);
      expect(statuses.filter((status) => status === 401)).toHaveLength(4);
      expect(await ctx.redis.exists(`auth:family:${familyId}`)).toBe(0);
    }
  });

  it('menolak rotasi bila pemilik sesi tidak cocok dan mencabut keluarganya', async () => {
    const repo = new AuthRepository(ctx.redis);
    await repo.saveRefreshSession('jti-a', 'fam-a', 10, 60);

    expect(await repo.rotateRefreshSession('jti-a', 'jti-b', 'fam-a', 99, 60)).toBe(false);
    expect(
      await ctx.redis.exists(['auth:refresh:jti-a', 'auth:refresh:jti-b', 'auth:family:fam-a'])
    ).toBe(0);
  });

  it('tidak menghidupkan kembali keluarga sesi yang sudah dicabut', async () => {
    const repo = new AuthRepository(ctx.redis);
    await repo.saveRefreshSession('jti-c', 'fam-c', 10, 60);
    await repo.revokeFamily('fam-c');

    expect(await repo.rotateRefreshSession('jti-c', 'jti-d', 'fam-c', 10, 60)).toBe(false);
    expect(await ctx.redis.exists(['auth:refresh:jti-d', 'auth:family:fam-c'])).toBe(0);
  });

  function readProfile(accessToken: string, userId: number): request.Test {
    return request(ctx.app)
      .get(`/api/v1/users/${userId}`)
      .set('Authorization', `Bearer ${accessToken}`);
  }

  function changePassword(accessToken: string, userId: number): request.Test {
    return request(ctx.app)
      .put(`/api/v1/users/${userId}/password`)
      .set('Authorization', `Bearer ${accessToken}`)
      .send({ password: NEW_PASSWORD, confirm_password: NEW_PASSWORD });
  }

  it('mencabut perangkat lain dan mempertahankan sesi aktif saat pengguna mengganti sandinya', async () => {
    const userId = await seed('ganti_sendiri');
    const current = await login('ganti_sendiri');
    const other = await login('ganti_sendiri');
    expect((await readProfile(other.accessToken, userId)).status).toBe(200);

    expect((await changePassword(current.accessToken, userId)).status).toBe(204);

    expect((await readProfile(other.accessToken, userId)).status).toBe(401);
    expect(await refreshStatus(other.refreshToken)).toBe(401);
    expect((await readProfile(current.accessToken, userId)).status).toBe(200);
    expect(await refreshStatus(current.refreshToken)).toBe(200);
  });

  it('mencabut semua sesi target tanpa menyentuh sesi admin saat admin mengganti sandi', async () => {
    const adminId = await seed('admin_uji', Role.admin);
    const userId = await seed('target_sandi');
    const admin = await login('admin_uji');
    const sessions = [await login('target_sandi'), await login('target_sandi')];

    expect((await changePassword(admin.accessToken, userId)).status).toBe(204);

    for (const session of sessions) {
      expect((await readProfile(session.accessToken, userId)).status).toBe(401);
      expect(await refreshStatus(session.refreshToken)).toBe(401);
    }
    expect((await readProfile(admin.accessToken, adminId)).status).toBe(200);
  });

  it('mencabut sesi yang sudah pernah dirotasi', async () => {
    const adminId = await seed('admin_uji', Role.admin);
    const userId = await seed('sudah_rotasi');
    const admin = await login('admin_uji');
    const first = await login('sudah_rotasi');
    const rotated = await request(ctx.app)
      .post('/api/v1/auth/refresh')
      .set('Cookie', [`refresh_token=${first.refreshToken}`]);
    expect(rotated.status).toBe(200);

    expect((await changePassword(admin.accessToken, userId)).status).toBe(204);

    expect((await readProfile(rotated.body.data.token as string, userId)).status).toBe(401);
    expect((await readProfile(admin.accessToken, adminId)).status).toBe(200);
  });

  it('mencabut semua sesi target saat akunnya dihapus', async () => {
    await seed('admin_uji', Role.admin);
    const userId = await seed('target_hapus');
    const admin = await login('admin_uji');
    const target = await login('target_hapus');

    const res = await request(ctx.app)
      .delete(`/api/v1/users/${userId}`)
      .set('Authorization', `Bearer ${admin.accessToken}`)
      .send({ confirm_password: PASSWORD });
    expect(res.status).toBe(204);

    expect((await readProfile(target.accessToken, userId)).status).toBe(401);
    expect(await refreshStatus(target.refreshToken)).toBe(401);
  });

  it('langsung menolak access token setelah logout', async () => {
    const userId = await seed('keluar');
    const session = await login('keluar');

    await request(ctx.app)
      .post('/api/v1/auth/logout')
      .set('Cookie', [`refresh_token=${session.refreshToken}`])
      .expect(204);

    expect((await readProfile(session.accessToken, userId)).status).toBe(401);
  });

  it('menjawab 500 dan membatalkan ganti sandi saat Redis tidak tersedia', async () => {
    const userId = await seed('redis_mati');
    const session = await login('redis_mati');
    const before = await ctx.prisma.users.findUniqueOrThrow({ where: { id: userId } });
    const claims = verifyAccessToken(session.accessToken, ctx.env.JWT_SECRET);

    const degraded = createApp({
      database: ctx.database,
      redis: createRedisClient(ctx.env.REDIS_URL),
      env: ctx.env
    });
    const res = await request(degraded)
      .get(`/api/v1/users/${userId}`)
      .set('Authorization', `Bearer ${session.accessToken}`);
    expect(res.status).toBe(500);

    const failing = new UserService(
      ctx.prisma,
      new UserRepository(ctx.prisma, ctx.database.callProcedure),
      new AuditService(new AuditRepository(ctx.prisma)),
      ctx.redis,
      new AuthRepository(createRedisClient(ctx.env.REDIS_URL)),
      4
    );
    await expect(failing.changePassword(claims, userId, NEW_PASSWORD)).rejects.toThrow();
    const after = await ctx.prisma.users.findUniqueOrThrow({ where: { id: userId } });
    expect(after.password_hash).toBe(before.password_hash);
  });

  it('langsung menolak perintah saat koneksi Redis terputus, tanpa mengantre', async () => {
    const target = new URL(ctx.env.REDIS_URL);
    const sockets = new Set<Socket>();
    const relay = createServer((inbound) => {
      const outbound = connect(Number(target.port || 6379), target.hostname);
      for (const socket of [inbound, outbound]) {
        sockets.add(socket);
        socket.on('error', () => undefined);
      }
      inbound.pipe(outbound).pipe(inbound);
    });
    await new Promise<void>((resolve) => relay.listen(0, '127.0.0.1', resolve));
    const relayUrl = new URL(ctx.env.REDIS_URL);
    relayUrl.hostname = '127.0.0.1';
    relayUrl.port = String((relay.address() as AddressInfo).port);

    const client = createRedisClient(relayUrl.toString());
    await client.connect();
    expect(await client.ping()).toBe('PONG');

    const disconnected = new Promise<void>((resolve) => client.once('error', () => resolve()));
    relay.close();
    sockets.forEach((socket) => socket.destroy());
    await disconnected;

    const outcome = await Promise.race([
      client.get('apa-saja').then(
        () => 'dijawab',
        () => 'ditolak'
      ),
      new Promise<string>((resolve) => setTimeout(() => resolve('menggantung'), 1_000))
    ]);
    client.destroy();
    expect(outcome).toBe('ditolak');
  });
});
