import 'dotenv/config';
import { PrismaClient, Role } from '../../src/generated/prisma/client';
import { Express } from 'express';
import { applyStoredProcedure } from '../../prisma/apply-procedure';
import { createApp } from '../../src/app';
import { createDatabase, Database } from '../../src/prisma/client';
import { EnvConfig, loadEnv, resetEnvCache } from '../../src/config/env';
import { hashPassword } from '../../src/utils/hash';
import {
  AppRedisClient,
  connectRedis,
  createRedisClient,
  disconnectRedis
} from '../../src/utils/redis';

export interface IntegrationTestContext {
  prisma: PrismaClient;
  database: Database;
  redis: AppRedisClient;
  env: EnvConfig;
  app: Express;
  resetState: () => Promise<void>;
  teardown: () => Promise<void>;
}

function resolveTestUrls(): { databaseUrl: string; redisUrl: string } {
  const databaseUrl = process.env.TEST_DATABASE_URL;
  const redisUrl = process.env.TEST_REDIS_URL ?? 'redis://127.0.0.1:6379/1';

  if (!databaseUrl || !databaseUrl.includes('user_management_test')) {
    throw new Error('TEST_DATABASE_URL harus mengarah ke database terisolasi user_management_test');
  }
  if (!redisUrl.endsWith('/1')) {
    throw new Error('TEST_REDIS_URL harus mengarah ke Redis DB index 1');
  }

  return { databaseUrl, redisUrl };
}

export async function createIntegrationContext(): Promise<IntegrationTestContext> {
  const { databaseUrl, redisUrl } = resolveTestUrls();

  const env = loadEnv({
    ...process.env,
    NODE_ENV: 'test',
    DATABASE_URL: databaseUrl,
    REDIS_URL: redisUrl,
    BCRYPT_ROUNDS: '4',
    RATE_LIMIT_WINDOW_MS: '600000',
    RATE_LIMIT_MAX: '1000'
  });

  process.env.NODE_ENV = 'test';
  process.env.DATABASE_URL = databaseUrl;
  process.env.REDIS_URL = redisUrl;
  process.env.BCRYPT_ROUNDS = '4';
  resetEnvCache();

  const database = createDatabase(databaseUrl);
  const { prisma } = database;
  await prisma.$connect();
  await applyStoredProcedure(prisma, databaseUrl);

  const redis = createRedisClient(redisUrl);
  await connectRedis(redis);

  const app = createApp({ database, redis, env });

  const resetState = async (): Promise<void> => {
    await prisma.audit_logs.deleteMany({});
    await prisma.users.deleteMany({});
    await redis.flushDb();
  };

  const teardown = async (): Promise<void> => {
    await resetState();
    await disconnectRedis(redis);
    await prisma.$disconnect();
  };

  return { prisma, database, redis, env, app, resetState, teardown };
}

export async function seedTestUser(
  prisma: PrismaClient,
  input: {
    username: string;
    name: string;
    password: string;
    role: Role;
    createdAt?: Date;
    deletedAt?: Date | null;
  }
): Promise<{ id: number; username: string; name: string; role: Role }> {
  const passwordHash = await hashPassword(input.password, 4);
  return prisma.users.create({
    data: {
      username: input.username,
      name: input.name,
      password_hash: passwordHash,
      role: input.role,
      created_at: input.createdAt,
      deleted_at: input.deletedAt ?? null
    },
    select: {
      id: true,
      username: true,
      name: true,
      role: true
    }
  });
}

export function extractCookieValue(
  setCookieHeader: string | string[] | undefined,
  cookieName: string
): string | undefined {
  const headers = Array.isArray(setCookieHeader)
    ? setCookieHeader
    : setCookieHeader
      ? [setCookieHeader]
      : [];

  for (const header of headers) {
    const match = header.match(new RegExp(`^${cookieName}=([^;]*)`));
    if (match) {
      return match[1];
    }
  }
  return undefined;
}
