import { Role } from '../../src/generated/prisma/client';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { REFRESH_TOKEN_TTL_SECONDS, verifyRefreshToken } from '../../src/utils/jwt';
import {
  createIntegrationContext,
  extractCookieValue,
  IntegrationTestContext,
  seedTestUser
} from './setup';

describe('integration/auth', () => {
  let ctx: IntegrationTestContext;

  beforeAll(async () => {
    ctx = await createIntegrationContext();
  });

  beforeEach(async () => {
    await ctx.resetState();
  });

  afterAll(async () => {
    if (ctx) {
      await ctx.teardown();
    }
  });

  it('POST /api/v1/auth/login returns 200 with HttpOnly cookie, no refreshToken in JSON, and stores 7d Redis session', async () => {
    await seedTestUser(ctx.prisma, {
      username: 'auth_admin',
      name: 'Auth Admin',
      password: 'password123',
      role: Role.admin
    });

    const response = await request(ctx.app)
      .post('/api/v1/auth/login')
      .send({ username: 'auth_admin', password: 'password123' });

    expect(response.status).toBe(200);
    expect(response.body.data.token).toEqual(expect.any(String));
    expect(response.body.data.expiredAt).toEqual(expect.any(String));
    expect(response.body.data.refreshToken).toBeUndefined();
    expect(response.body.data.user.username).toBe('auth_admin');
    expect(response.body.data.user.password_hash).toBeUndefined();

    const setCookie = response.headers['set-cookie'];
    const cookieList = Array.isArray(setCookie) ? setCookie : [setCookie];
    const refreshCookieHeader = cookieList.find((c) => c.startsWith('refresh_token='));
    expect(refreshCookieHeader).toBeDefined();
    expect(refreshCookieHeader).toContain('HttpOnly');
    expect(refreshCookieHeader).toContain('SameSite=Lax');
    expect(refreshCookieHeader).toContain('Path=/api/v1/auth');

    const refreshToken = extractCookieValue(setCookie, 'refresh_token');
    expect(refreshToken).toBeTruthy();

    const claims = verifyRefreshToken(refreshToken as string, ctx.env.JWT_REFRESH_SECRET);
    const refreshKey = `auth:refresh:${claims.jti}`;
    const familyKey = `auth:family:${claims.familyId}`;

    const [storedSession, storedFamily, ttl] = await Promise.all([
      ctx.redis.get(refreshKey),
      ctx.redis.get(familyKey),
      ctx.redis.ttl(refreshKey)
    ]);

    expect(storedSession).toBeTruthy();
    expect(storedFamily).toBe(claims.jti);
    expect(ttl).toBeGreaterThan(REFRESH_TOKEN_TTL_SECONDS - 60);
    expect(ttl).toBeLessThanOrEqual(REFRESH_TOKEN_TTL_SECONDS);
  });

  it('POST /api/v1/auth/login rejects unknown, wrong-password, soft-deleted users with 401 and bad input with 400', async () => {
    await seedTestUser(ctx.prisma, {
      username: 'active_user',
      name: 'Active User',
      password: 'password123',
      role: Role.user
    });
    await seedTestUser(ctx.prisma, {
      username: 'deleted_user',
      name: 'Deleted User',
      password: 'password123',
      role: Role.user,
      deletedAt: new Date()
    });

    const notFound = await request(ctx.app)
      .post('/api/v1/auth/login')
      .send({ username: 'unknown_user', password: 'password123' });
    expect(notFound.status).toBe(401);
    expect(notFound.body).toEqual({ message: 'username atau password salah' });

    const wrongPass = await request(ctx.app)
      .post('/api/v1/auth/login')
      .send({ username: 'active_user', password: 'wrongpassword' });
    expect(wrongPass.status).toBe(401);
    expect(wrongPass.body).toEqual({ message: 'username atau password salah' });

    const deleted = await request(ctx.app)
      .post('/api/v1/auth/login')
      .send({ username: 'deleted_user', password: 'password123' });
    expect(deleted.status).toBe(401);
    expect(deleted.body).toEqual({ message: 'username atau password salah' });

    const invalid = await request(ctx.app)
      .post('/api/v1/auth/login')
      .send({ username: 'ab', password: '123' });
    expect(invalid.status).toBe(400);
    expect(invalid.body.message).toBe('Invalid Input');
    expect(invalid.body.validations).toHaveProperty('username');
    expect(invalid.body.validations).toHaveProperty('password');
  });

  it('POST /api/v1/auth/refresh rotates token via cookie and fallback body, and revokes entire family on reuse', async () => {
    await seedTestUser(ctx.prisma, {
      username: 'rotate_user',
      name: 'Rotate User',
      password: 'password123',
      role: Role.user
    });

    const loginRes = await request(ctx.app)
      .post('/api/v1/auth/login')
      .send({ username: 'rotate_user', password: 'password123' });
    const token1 = extractCookieValue(loginRes.headers['set-cookie'], 'refresh_token') as string;
    const claims1 = verifyRefreshToken(token1, ctx.env.JWT_REFRESH_SECRET);

    const refreshViaCookie = await request(ctx.app)
      .post('/api/v1/auth/refresh')
      .set('Cookie', [`refresh_token=${token1}`]);

    expect(refreshViaCookie.status).toBe(200);
    expect(refreshViaCookie.body.data.token).toEqual(expect.any(String));
    expect(refreshViaCookie.body.data.refreshToken).toBeUndefined();

    const token2 = extractCookieValue(
      refreshViaCookie.headers['set-cookie'],
      'refresh_token'
    ) as string;
    const claims2 = verifyRefreshToken(token2, ctx.env.JWT_REFRESH_SECRET);
    expect(claims2.familyId).toBe(claims1.familyId);
    expect(claims2.jti).not.toBe(claims1.jti);
    expect(await ctx.redis.get(`auth:refresh:${claims1.jti}`)).toBeNull();
    expect(await ctx.redis.get(`auth:refresh:${claims2.jti}`)).toBeTruthy();

    const refreshViaBody = await request(ctx.app)
      .post('/api/v1/auth/refresh')
      .send({ refreshToken: token2 });

    expect(refreshViaBody.status).toBe(200);
    const token3 = extractCookieValue(
      refreshViaBody.headers['set-cookie'],
      'refresh_token'
    ) as string;
    const claims3 = verifyRefreshToken(token3, ctx.env.JWT_REFRESH_SECRET);
    expect(claims3.familyId).toBe(claims1.familyId);

    const reuseAttempt = await request(ctx.app)
      .post('/api/v1/auth/refresh')
      .set('Cookie', [`refresh_token=${token1}`]);
    expect(reuseAttempt.status).toBe(401);
    expect(reuseAttempt.body).toEqual({ message: 'Unauthorized' });

    expect(await ctx.redis.get(`auth:family:${claims1.familyId}`)).toBeNull();
    expect(await ctx.redis.get(`auth:refresh:${claims3.jti}`)).toBeNull();

    const latestAfterRevoke = await request(ctx.app)
      .post('/api/v1/auth/refresh')
      .set('Cookie', [`refresh_token=${token3}`]);
    expect(latestAfterRevoke.status).toBe(401);
  });

  it('POST /api/v1/auth/refresh rejects missing token and soft-deleted user', async () => {
    const user = await seedTestUser(ctx.prisma, {
      username: 'soon_deleted',
      name: 'Soon Deleted',
      password: 'password123',
      role: Role.user
    });

    const missing = await request(ctx.app).post('/api/v1/auth/refresh').send({});
    expect(missing.status).toBe(401);

    const loginRes = await request(ctx.app)
      .post('/api/v1/auth/login')
      .send({ username: 'soon_deleted', password: 'password123' });
    const refreshToken = extractCookieValue(
      loginRes.headers['set-cookie'],
      'refresh_token'
    ) as string;
    const claims = verifyRefreshToken(refreshToken, ctx.env.JWT_REFRESH_SECRET);

    await ctx.prisma.users.update({
      where: { id: user.id },
      data: { deleted_at: new Date() }
    });

    const res = await request(ctx.app)
      .post('/api/v1/auth/refresh')
      .set('Cookie', [`refresh_token=${refreshToken}`]);
    expect(res.status).toBe(401);
    expect(await ctx.redis.get(`auth:family:${claims.familyId}`)).toBeNull();
  });

  it('POST /api/v1/auth/logout deletes Redis session, clears cookie, and stays idempotent', async () => {
    await seedTestUser(ctx.prisma, {
      username: 'logout_user',
      name: 'Logout User',
      password: 'password123',
      role: Role.user
    });

    const loginRes = await request(ctx.app)
      .post('/api/v1/auth/login')
      .send({ username: 'logout_user', password: 'password123' });
    const refreshToken = extractCookieValue(
      loginRes.headers['set-cookie'],
      'refresh_token'
    ) as string;
    const claims = verifyRefreshToken(refreshToken, ctx.env.JWT_REFRESH_SECRET);

    const logoutRes = await request(ctx.app)
      .post('/api/v1/auth/logout')
      .set('Cookie', [`refresh_token=${refreshToken}`]);

    expect(logoutRes.status).toBe(204);
    expect(await ctx.redis.get(`auth:refresh:${claims.jti}`)).toBeNull();
    expect(await ctx.redis.get(`auth:family:${claims.familyId}`)).toBeNull();

    const setCookie = logoutRes.headers['set-cookie'];
    const cookieList = Array.isArray(setCookie) ? setCookie : [setCookie];
    const cleared = cookieList.find((c) => c.startsWith('refresh_token='));
    expect(cleared).toContain('refresh_token=;');
    expect(cleared).toContain('Path=/api/v1/auth');

    const secondLogout = await request(ctx.app).post('/api/v1/auth/logout').send({ refreshToken });
    expect(secondLogout.status).toBe(204);

    const refreshAfterLogout = await request(ctx.app)
      .post('/api/v1/auth/refresh')
      .send({ refreshToken });
    expect(refreshAfterLogout.status).toBe(401);
  });
});
