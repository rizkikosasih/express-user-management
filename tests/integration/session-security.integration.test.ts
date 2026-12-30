import { randomBytes } from 'crypto';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { Role } from '../../src/generated/prisma/client';
import { AuthRepository } from '../../src/repositories/auth.repository';
import { verifyRefreshToken } from '../../src/utils/jwt';
import {
  createIntegrationContext,
  extractCookieValue,
  IntegrationTestContext,
  seedTestUser
} from './setup';

const PASSWORD = randomPassword();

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
});
