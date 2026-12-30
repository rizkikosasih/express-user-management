import { Role } from '../../src/generated/prisma/client';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createApp } from '../../src/app';
import { USERS_DETAIL_KEY_PREFIX, USERS_LIST_VERSION_KEY } from '../../src/services/user.service';
import { hashPassword } from '../../src/utils/hash';
import { AppRedisClient } from '../../src/utils/redis';
import { createIntegrationContext, IntegrationTestContext, seedTestUser } from './setup';

async function loginAndGetToken(
  ctx: IntegrationTestContext,
  username: string,
  password: string
): Promise<string> {
  const res = await request(ctx.app).post('/api/v1/auth/login').send({ username, password });
  expect(res.status).toBe(200);
  return res.body.data.token as string;
}

describe('integration/users, health, docs, and rate limiter', () => {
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

  it('enforces complete RBAC and FGAC matrix for admin vs user including role escalation and self-delete protection', async () => {
    const admin = await seedTestUser(ctx.prisma, {
      username: 'fgac_admin',
      name: 'FGAC Admin',
      password: 'password123',
      role: Role.admin
    });
    const user1 = await seedTestUser(ctx.prisma, {
      username: 'fgac_user1',
      name: 'FGAC User One',
      password: 'password123',
      role: Role.user
    });
    const user2 = await seedTestUser(ctx.prisma, {
      username: 'fgac_user2',
      name: 'FGAC User Two',
      password: 'password123',
      role: Role.user
    });

    const unauth = await request(ctx.app).get('/api/v1/users');
    expect(unauth.status).toBe(401);

    const adminToken = await loginAndGetToken(ctx, 'fgac_admin', 'password123');
    const user1Token = await loginAndGetToken(ctx, 'fgac_user1', 'password123');

    expect(
      (await request(ctx.app).get('/api/v1/users').set('Authorization', `Bearer ${user1Token}`))
        .status
    ).toBe(403);
    expect(
      (
        await request(ctx.app)
          .get('/api/v1/users/summary')
          .set('Authorization', `Bearer ${user1Token}`)
      ).status
    ).toBe(403);
    expect(
      (
        await request(ctx.app)
          .get('/api/v1/users/export')
          .set('Authorization', `Bearer ${user1Token}`)
      ).status
    ).toBe(403);
    expect(
      (
        await request(ctx.app)
          .post('/api/v1/users')
          .set('Authorization', `Bearer ${user1Token}`)
          .send({
            name: 'Blocked Create',
            username: 'blocked_create',
            password: 'UserPassword1!',
            confirm_password: 'UserPassword1!',
            role: 'user'
          })
      ).status
    ).toBe(403);
    expect(
      (
        await request(ctx.app)
          .delete(`/api/v1/users/${user2.id}`)
          .set('Authorization', `Bearer ${user1Token}`)
          .send({ confirm_password: 'password123' })
      ).status
    ).toBe(403);
    expect(
      (
        await request(ctx.app)
          .get(`/api/v1/users/${user2.id}`)
          .set('Authorization', `Bearer ${user1Token}`)
      ).status
    ).toBe(403);
    expect(
      (
        await request(ctx.app)
          .put(`/api/v1/users/${user2.id}`)
          .set('Authorization', `Bearer ${user1Token}`)
          .send({ name: 'Other Edit', username: 'fgac_user2', role: 'user' })
      ).status
    ).toBe(403);
    expect(
      (
        await request(ctx.app)
          .patch(`/api/v1/users/${user2.id}`)
          .set('Authorization', `Bearer ${user1Token}`)
          .send({ name: 'Other Patch' })
      ).status
    ).toBe(403);
    expect(
      (
        await request(ctx.app)
          .put(`/api/v1/users/${user2.id}/password`)
          .set('Authorization', `Bearer ${user1Token}`)
          .send({ password: 'NewPassword1!', confirm_password: 'NewPassword1!' })
      ).status
    ).toBe(403);
    expect(
      (
        await request(ctx.app)
          .post(`/api/v1/users/${user2.id}/restore`)
          .set('Authorization', `Bearer ${user1Token}`)
      ).status
    ).toBe(403);

    const ownDetail = await request(ctx.app)
      .get(`/api/v1/users/${user1.id}`)
      .set('Authorization', `Bearer ${user1Token}`);
    expect(ownDetail.status).toBe(200);
    expect(ownDetail.body.data.username).toBe('fgac_user1');

    const putEscalation = await request(ctx.app)
      .put(`/api/v1/users/${user1.id}`)
      .set('Authorization', `Bearer ${user1Token}`)
      .send({ name: 'Self Escalate', username: 'fgac_user1', role: 'admin' });
    expect(putEscalation.status).toBe(403);

    const patchEscalation = await request(ctx.app)
      .patch(`/api/v1/users/${user1.id}`)
      .set('Authorization', `Bearer ${user1Token}`)
      .send({ role: 'admin' });
    expect(patchEscalation.status).toBe(403);

    const patchSameRoleBlocked = await request(ctx.app)
      .patch(`/api/v1/users/${user1.id}`)
      .set('Authorization', `Bearer ${user1Token}`)
      .send({ role: 'user' });
    expect(patchSameRoleBlocked.status).toBe(403);

    const ownPut = await request(ctx.app)
      .put(`/api/v1/users/${user1.id}`)
      .set('Authorization', `Bearer ${user1Token}`)
      .send({ name: 'FGAC User Put', username: 'fgac_user1', role: 'user' });
    expect(ownPut.status).toBe(200);
    expect(ownPut.body.data.name).toBe('FGAC User Put');

    const ownPatch = await request(ctx.app)
      .patch(`/api/v1/users/${user1.id}`)
      .set('Authorization', `Bearer ${user1Token}`)
      .send({ name: 'FGAC User Patched' });
    expect(ownPatch.status).toBe(200);
    expect(ownPatch.body.data.name).toBe('FGAC User Patched');

    const ownPassword = await request(ctx.app)
      .put(`/api/v1/users/${user1.id}/password`)
      .set('Authorization', `Bearer ${user1Token}`)
      .send({ password: 'UpdatedPass1!', confirm_password: 'UpdatedPass1!' });
    expect(ownPassword.status).toBe(204);

    const relogin = await request(ctx.app)
      .post('/api/v1/auth/login')
      .send({ username: 'fgac_user1', password: 'UpdatedPass1!' });
    expect(relogin.status).toBe(200);

    const selfDelete = await request(ctx.app)
      .delete(`/api/v1/users/${admin.id}`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ confirm_password: 'password123' });
    expect(selfDelete.status).toBe(403);
  });

  it('supports pagination, filters, allowlist sorting, and standard 400/404 error envelopes', async () => {
    await seedTestUser(ctx.prisma, {
      username: 'list_admin',
      name: 'Zeta Admin',
      password: 'password123',
      role: Role.admin,
      createdAt: new Date('2026-01-01T10:00:00.000Z')
    });
    await seedTestUser(ctx.prisma, {
      username: 'alpha_member',
      name: 'Alpha Member',
      password: 'password123',
      role: Role.user,
      createdAt: new Date('2026-02-10T10:00:00.000Z')
    });
    await seedTestUser(ctx.prisma, {
      username: 'beta_member',
      name: 'Beta Member',
      password: 'password123',
      role: Role.user,
      createdAt: new Date('2026-03-15T10:00:00.000Z')
    });
    await seedTestUser(ctx.prisma, {
      username: 'ghost_member',
      name: 'Ghost Deleted',
      password: 'password123',
      role: Role.user,
      deletedAt: new Date('2026-03-20T10:00:00.000Z')
    });

    const adminToken = await loginAndGetToken(ctx, 'list_admin', 'password123');

    const paginated = await request(ctx.app)
      .get('/api/v1/users?page=1&limit=2&sortBy=username&sortDir=asc')
      .set('Authorization', `Bearer ${adminToken}`);

    expect(paginated.status).toBe(200);
    expect(paginated.body.meta).toEqual({
      totalData: 3,
      totalPage: 2,
      currentPage: 1,
      perPage: 2
    });
    expect(paginated.body.data.map((u: { username: string }) => u.username)).toEqual([
      'alpha_member',
      'beta_member'
    ]);

    const filtered = await request(ctx.app)
      .get('/api/v1/users?q=member&role=user&createdFrom=2026-03-01&createdTo=2026-03-31')
      .set('Authorization', `Bearer ${adminToken}`);
    expect(filtered.status).toBe(200);
    expect(filtered.body.meta.totalData).toBe(1);
    expect(filtered.body.data[0].username).toBe('beta_member');

    const deletedOnly = await request(ctx.app)
      .get('/api/v1/users?status=deleted')
      .set('Authorization', `Bearer ${adminToken}`);
    expect(deletedOnly.status).toBe(200);
    expect(deletedOnly.body.meta.totalData).toBe(1);
    expect(deletedOnly.body.data[0].username).toBe('ghost_member');

    const allStatuses = await request(ctx.app)
      .get('/api/v1/users?status=all&sortBy=id&sortDir=asc')
      .set('Authorization', `Bearer ${adminToken}`);
    expect(allStatuses.status).toBe(200);
    expect(allStatuses.body.meta.totalData).toBe(4);

    const badSort = await request(ctx.app)
      .get('/api/v1/users?sortBy=password_hash')
      .set('Authorization', `Bearer ${adminToken}`);
    expect(badSort.status).toBe(400);
    expect(badSort.body.message).toBe('Invalid Input');
    expect(badSort.body.validations).toHaveProperty('sortBy');

    const badDateRange = await request(ctx.app)
      .get('/api/v1/users?createdFrom=2026-04-01&createdTo=2026-03-01')
      .set('Authorization', `Bearer ${adminToken}`);
    expect(badDateRange.status).toBe(400);
    expect(badDateRange.body.validations).toHaveProperty('createdTo');

    const malformedJson = await request(ctx.app)
      .post('/api/v1/users')
      .set('Authorization', `Bearer ${adminToken}`)
      .set('Content-Type', 'application/json')
      .send('{"name": "broken"');
    expect(malformedJson.status).toBe(400);
    expect(malformedJson.body).toEqual({ message: 'Bad Request' });

    const notFoundRoute = await request(ctx.app).get('/api/v1/unknown-endpoint');
    expect(notFoundRoute.status).toBe(404);
    expect(notFoundRoute.body).toEqual({ message: 'Resource tidak ditemukan' });
  });

  it('caches list and detail in Redis with 60s TTL and invalidates automatically on mutations', async () => {
    await seedTestUser(ctx.prisma, {
      username: 'cache_admin',
      name: 'Cache Admin',
      password: 'password123',
      role: Role.admin
    });
    const target = await seedTestUser(ctx.prisma, {
      username: 'cache_target',
      name: 'Original Cached Name',
      password: 'password123',
      role: Role.user
    });

    const adminToken = await loginAndGetToken(ctx, 'cache_admin', 'password123');

    const firstList = await request(ctx.app)
      .get('/api/v1/users?page=1&limit=10')
      .set('Authorization', `Bearer ${adminToken}`);
    expect(firstList.status).toBe(200);

    const listKeys = await ctx.redis.keys('users:list:v0:*');
    expect(listKeys.length).toBe(1);
    const listTtl = await ctx.redis.ttl(listKeys[0] as string);
    expect(listTtl).toBeGreaterThan(0);
    expect(listTtl).toBeLessThanOrEqual(60);

    const firstDetail = await request(ctx.app)
      .get(`/api/v1/users/${target.id}`)
      .set('Authorization', `Bearer ${adminToken}`);
    expect(firstDetail.status).toBe(200);

    const detailKey = `${USERS_DETAIL_KEY_PREFIX}${target.id}`;
    const detailTtl = await ctx.redis.ttl(detailKey);
    expect(detailTtl).toBeGreaterThan(0);
    expect(detailTtl).toBeLessThanOrEqual(60);

    await ctx.prisma.users.update({
      where: { id: target.id },
      data: { name: 'Direct DB Bypass' }
    });

    const cachedDetail = await request(ctx.app)
      .get(`/api/v1/users/${target.id}`)
      .set('Authorization', `Bearer ${adminToken}`);
    expect(cachedDetail.body.data.name).toBe('Original Cached Name');

    const patchRes = await request(ctx.app)
      .patch(`/api/v1/users/${target.id}`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ name: 'Fresh Mutated Name' });
    expect(patchRes.status).toBe(200);

    expect(await ctx.redis.get(detailKey)).toBeNull();
    expect(await ctx.redis.get(USERS_LIST_VERSION_KEY)).toBe('1');

    const freshDetail = await request(ctx.app)
      .get(`/api/v1/users/${target.id}`)
      .set('Authorization', `Bearer ${adminToken}`);
    expect(freshDetail.body.data.name).toBe('Fresh Mutated Name');

    const freshList = await request(ctx.app)
      .get('/api/v1/users?page=1&limit=10')
      .set('Authorization', `Bearer ${adminToken}`);
    const refreshedTarget = freshList.body.data.find(
      (item: { id: number }) => item.id === target.id
    );
    expect(refreshedTarget.name).toBe('Fresh Mutated Name');

    const postCreate = await request(ctx.app)
      .post('/api/v1/users')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({
        name: 'Cache Post User',
        username: 'cache_post_user',
        password: 'Password123!',
        confirm_password: 'Password123!',
        role: 'user'
      });
    expect(postCreate.status).toBe(201);
    expect(await ctx.redis.get(USERS_LIST_VERSION_KEY)).toBe('2');

    const putTarget = await request(ctx.app)
      .put(`/api/v1/users/${target.id}`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({
        name: 'Fresh Put Name',
        username: 'cache_target',
        role: 'user'
      });
    expect(putTarget.status).toBe(200);
    expect(await ctx.redis.get(detailKey)).toBeNull();
    expect(await ctx.redis.get(USERS_LIST_VERSION_KEY)).toBe('3');

    await request(ctx.app)
      .get(`/api/v1/users/${target.id}`)
      .set('Authorization', `Bearer ${adminToken}`);
    expect(await ctx.redis.get(detailKey)).not.toBeNull();

    const deleteTarget = await request(ctx.app)
      .delete(`/api/v1/users/${target.id}`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ confirm_password: 'password123' });
    expect(deleteTarget.status).toBe(204);
    expect(await ctx.redis.get(detailKey)).toBeNull();
    expect(await ctx.redis.get(USERS_LIST_VERSION_KEY)).toBe('4');
  });

  it('performs full CRUD lifecycle with Location header, 409 conflicts, admin delete confirmation, and atomic audit_logs', async () => {
    await seedTestUser(ctx.prisma, {
      username: 'crud_admin',
      name: 'CRUD Admin',
      password: 'adminPassword1',
      role: Role.admin
    });
    const adminToken = await loginAndGetToken(ctx, 'crud_admin', 'adminPassword1');

    const weakCreate = await request(ctx.app)
      .post('/api/v1/users')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({
        name: 'Weak Account',
        username: 'weak_acc',
        password: 'password123',
        confirm_password: 'password123',
        role: 'user'
      });
    expect(weakCreate.status).toBe(400);
    expect(weakCreate.body.message).toBe('Invalid Input');
    expect(weakCreate.body.validations).toHaveProperty('password');

    const createRes = await request(ctx.app)
      .post('/api/v1/users')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({
        name: 'Created Account',
        username: 'created_acc',
        password: 'UserPassword1!',
        confirm_password: 'UserPassword1!',
        role: 'user'
      });

    expect(createRes.status).toBe(201);
    const createdId = createRes.body.data.id as number;
    expect(createRes.headers.location).toBe(`/api/v1/users/${createdId}`);
    expect(createRes.body.data.password_hash).toBeUndefined();

    const conflictCreate = await request(ctx.app)
      .post('/api/v1/users')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({
        name: 'Duplicate Account',
        username: 'created_acc',
        password: 'UserPassword1!',
        confirm_password: 'UserPassword1!',
        role: 'user'
      });
    expect(conflictCreate.status).toBe(409);
    expect(conflictCreate.body).toEqual({ message: 'Username sudah digunakan' });

    const putRes = await request(ctx.app)
      .put(`/api/v1/users/${createdId}`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({
        name: 'Replaced Account',
        username: 'replaced_acc',
        role: 'admin'
      });
    expect(putRes.status).toBe(200);
    expect(putRes.body.data.role).toBe('admin');

    const patchRes = await request(ctx.app)
      .patch(`/api/v1/users/${createdId}`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ name: 'Patched Account' });
    expect(patchRes.status).toBe(200);
    expect(patchRes.body.data.name).toBe('Patched Account');

    const weakPwRes = await request(ctx.app)
      .put(`/api/v1/users/${createdId}/password`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ password: 'weakpassword', confirm_password: 'weakpassword' });
    expect(weakPwRes.status).toBe(400);
    expect(weakPwRes.body.validations).toHaveProperty('password');

    const pwRes = await request(ctx.app)
      .put(`/api/v1/users/${createdId}/password`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ password: 'BrandNewPass1!', confirm_password: 'BrandNewPass1!' });
    expect(pwRes.status).toBe(204);

    const wrongDelete = await request(ctx.app)
      .delete(`/api/v1/users/${createdId}`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ confirm_password: 'wrongAdminPass' });
    expect(wrongDelete.status).toBe(400);
    expect(wrongDelete.body.message).toBe('Invalid Input');
    expect(wrongDelete.body.validations).toHaveProperty('confirm_password');

    const deleteRes = await request(ctx.app)
      .delete(`/api/v1/users/${createdId}`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ confirm_password: 'adminPassword1' });
    expect(deleteRes.status).toBe(204);

    const dbDeleted = await ctx.prisma.users.findUnique({ where: { id: createdId } });
    expect(dbDeleted?.deleted_at).not.toBeNull();

    const getAfterDelete = await request(ctx.app)
      .get(`/api/v1/users/${createdId}`)
      .set('Authorization', `Bearer ${adminToken}`);
    expect(getAfterDelete.status).toBe(404);
    expect(getAfterDelete.body).toEqual({ message: 'User tidak ditemukan' });

    const restoreMissing = await request(ctx.app)
      .post('/api/v1/users/999999/restore')
      .set('Authorization', `Bearer ${adminToken}`);
    expect(restoreMissing.status).toBe(404);

    const restoreRes = await request(ctx.app)
      .post(`/api/v1/users/${createdId}/restore`)
      .set('Authorization', `Bearer ${adminToken}`);
    expect(restoreRes.status).toBe(200);
    expect(restoreRes.body.data.deleted_at).toBeNull();

    const restoreConflict = await request(ctx.app)
      .post(`/api/v1/users/${createdId}/restore`)
      .set('Authorization', `Bearer ${adminToken}`);
    expect(restoreConflict.status).toBe(409);

    const logs = await ctx.prisma.audit_logs.findMany({
      where: { entity_id: createdId },
      orderBy: { id: 'asc' }
    });
    expect(logs.map((entry) => entry.action)).toEqual([
      'CREATE',
      'UPDATE',
      'UPDATE',
      'UPDATE_PASSWORD',
      'DELETE',
      'RESTORE'
    ]);

    const serializedLogs = JSON.stringify(logs);
    expect(serializedLogs).not.toContain('password_hash');
    expect(serializedLogs).not.toContain('UserPassword1!');
    expect(serializedLogs).not.toContain('BrandNewPass1!');

    const passwordLog = logs.find((entry) => entry.action === 'UPDATE_PASSWORD');
    expect(passwordLog?.before).toBeNull();
    expect(passwordLog?.after).toEqual({ passwordChanged: true });
  });

  it('GET /api/v1/users/summary executes real MySQL stored procedure sp_count_active_users_by_role', async () => {
    await seedTestUser(ctx.prisma, {
      username: 'sum_admin1',
      name: 'Summary Admin 1',
      password: 'password123',
      role: Role.admin
    });
    await seedTestUser(ctx.prisma, {
      username: 'sum_admin2',
      name: 'Summary Admin 2',
      password: 'password123',
      role: Role.admin
    });
    await seedTestUser(ctx.prisma, {
      username: 'sum_user1',
      name: 'Summary User 1',
      password: 'password123',
      role: Role.user
    });
    await seedTestUser(ctx.prisma, {
      username: 'sum_deleted',
      name: 'Summary Deleted',
      password: 'password123',
      role: Role.user,
      deletedAt: new Date()
    });

    const adminToken = await loginAndGetToken(ctx, 'sum_admin1', 'password123');
    const res = await request(ctx.app)
      .get('/api/v1/users/summary')
      .set('Authorization', `Bearer ${adminToken}`);

    expect(res.status).toBe(200);
    expect(res.body).toEqual({
      data: [
        { role: 'admin', total: 2 },
        { role: 'user', total: 1 }
      ]
    });
  });

  it('GET /api/v1/users/export streams filtered, sorted, sanitized CSV including >= 5000 rows dataset', async () => {
    await seedTestUser(ctx.prisma, {
      username: 'export_admin',
      name: 'Export Admin',
      password: 'password123',
      role: Role.admin
    });
    await seedTestUser(ctx.prisma, {
      username: '=evil_csv',
      name: '+Injected Formula',
      password: 'password123',
      role: Role.user
    });

    const sharedHash = await hashPassword('bulkPassword1', 4);
    const bulkUsers = Array.from({ length: 5000 }, (_, idx) => ({
      username: `bulk_user_${String(idx + 1).padStart(4, '0')}`,
      name: `Bulk User ${idx + 1}`,
      password_hash: sharedHash,
      role: Role.user
    }));
    await ctx.prisma.users.createMany({ data: bulkUsers });

    const adminToken = await loginAndGetToken(ctx, 'export_admin', 'password123');

    const formulaExport = await request(ctx.app)
      .get('/api/v1/users/export?q=evil_csv&role=user&sortBy=username&sortDir=asc')
      .set('Authorization', `Bearer ${adminToken}`);

    expect(formulaExport.status).toBe(200);
    expect(formulaExport.headers['content-type']).toContain('text/csv');
    expect(formulaExport.headers['content-disposition']).toBe(
      'attachment; filename="users-export.csv"'
    );
    expect(formulaExport.text).toContain("'=evil_csv");
    expect(formulaExport.text).toContain("'+Injected Formula");
    expect(formulaExport.text).not.toContain('password_hash');

    const largeExport = await request(ctx.app)
      .get('/api/v1/users/export?role=user&sortBy=id&sortDir=asc')
      .set('Authorization', `Bearer ${adminToken}`);

    expect(largeExport.status).toBe(200);
    const lines = largeExport.text.trim().split('\n');
    expect(lines[0]).toBe('id,username,name,role,created_by,updated_by,created_at,updated_at');
    expect(lines.length).toBe(5002);
    expect(largeExport.text).not.toContain('password_hash');
  });

  it('serves GET /api/v1/health (200 & 503 degraded), GET /api/docs.json (OpenAPI 3.0.3), Swagger UI, and 429 rate limiter', async () => {
    const healthOk = await request(ctx.app).get('/api/v1/health');
    expect(healthOk.status).toBe(200);
    expect(healthOk.body.status).toBe('ok');
    expect(healthOk.body.services).toEqual({ database: 'up', redis: 'up' });

    const closedRedis = { isOpen: false } as unknown as AppRedisClient;
    const degradedApp = createApp({ database: ctx.database, redis: closedRedis, env: ctx.env });
    const healthDegraded = await request(degradedApp).get('/api/v1/health');
    expect(healthDegraded.status).toBe(503);
    expect(healthDegraded.body.status).toBe('degraded');
    expect(healthDegraded.body.services).toEqual({ database: 'up', redis: 'down' });

    const docsJson = await request(ctx.app).get('/api/docs.json');
    expect(docsJson.status).toBe(200);
    expect(docsJson.body.openapi).toBe('3.0.3');
    expect(docsJson.body.components.securitySchemes).toHaveProperty('bearerAuth');
    expect(docsJson.body.components.securitySchemes).toHaveProperty('refreshCookie');
    const paths = Object.keys(docsJson.body.paths as Record<string, unknown>);
    expect(paths).toEqual(
      expect.arrayContaining([
        '/api/v1/health',
        '/api/v1/auth/login',
        '/api/v1/auth/refresh',
        '/api/v1/auth/logout',
        '/api/v1/users',
        '/api/v1/users/summary',
        '/api/v1/users/export',
        '/api/v1/users/{id}',
        '/api/v1/users/{id}/password',
        '/api/v1/users/{id}/restore'
      ])
    );

    const swaggerUiRes = await request(ctx.app).get('/api/docs/');
    expect(swaggerUiRes.status).toBe(200);
    expect(swaggerUiRes.text).toContain('Swagger UI');

    const limitedApp = createApp({
      database: ctx.database,
      redis: ctx.redis,
      env: ctx.env,
      rateLimitMax: 3,
      rateLimitWindowMs: 60000
    });

    for (let i = 0; i < 3; i += 1) {
      const ok = await request(limitedApp).get('/api/v1/health');
      expect(ok.status).toBe(200);
    }

    const blocked = await request(limitedApp).get('/api/v1/health');
    expect(blocked.status).toBe(429);
    expect(blocked.body).toEqual({
      message: 'Terlalu banyak permintaan, coba lagi nanti'
    });
  });
});
