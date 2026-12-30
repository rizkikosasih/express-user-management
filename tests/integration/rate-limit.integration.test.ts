import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApp } from '../../src/app';
import { createIntegrationContext, IntegrationTestContext } from './setup';

const HEALTH_PATH = '/api/v1/health';

describe('integration/rate limit di balik proxy', () => {
  let ctx: IntegrationTestContext;

  beforeAll(async () => {
    ctx = await createIntegrationContext();
  });

  afterAll(async () => {
    await ctx.teardown();
  });

  async function hit(app: ReturnType<typeof createApp>, forwardedFor: string): Promise<number> {
    const res = await request(app).get(HEALTH_PATH).set('X-Forwarded-For', forwardedFor);
    return res.status;
  }

  it('memisahkan kuota per IP klien saat satu proxy dipercaya', async () => {
    const app = createApp({
      database: ctx.database,
      redis: ctx.redis,
      env: { ...ctx.env, TRUST_PROXY_HOPS: 1 },
      rateLimitMax: 2
    });

    expect(await hit(app, '203.0.113.10')).toBe(200);
    expect(await hit(app, '203.0.113.10')).toBe(200);
    expect(await hit(app, '203.0.113.10')).toBe(429);
    expect(await hit(app, '203.0.113.20')).toBe(200);
  });

  it('mengabaikan alamat palsu yang disisipkan klien di depan alamat dari proxy', async () => {
    const app = createApp({
      database: ctx.database,
      redis: ctx.redis,
      env: { ...ctx.env, TRUST_PROXY_HOPS: 1 },
      rateLimitMax: 1
    });

    expect(await hit(app, '198.51.100.1, 203.0.113.10')).toBe(200);
    expect(await hit(app, '198.51.100.2, 203.0.113.10')).toBe(429);
  });

  it('mengabaikan X-Forwarded-For saat tidak ada proxy yang dipercaya', async () => {
    const app = createApp({
      database: ctx.database,
      redis: ctx.redis,
      env: { ...ctx.env, TRUST_PROXY_HOPS: 0 },
      rateLimitMax: 1
    });

    expect(await hit(app, '203.0.113.10')).toBe(200);
    expect(await hit(app, '203.0.113.20')).toBe(429);
  });
});
