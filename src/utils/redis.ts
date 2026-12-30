import { createClient, RedisClientType } from 'redis';
import { getEnv } from '../config/env';
import { logger } from './logger';

export type AppRedisClient = RedisClientType;

let defaultClient: AppRedisClient | null = null;

export function createRedisClient(url?: string): AppRedisClient {
  const client = createClient({
    url: url ?? getEnv().REDIS_URL,
    disableOfflineQueue: true
  });

  client.on('error', (err: unknown) => {
    logger.error('Redis client error', {
      error: err instanceof Error ? err.message : String(err)
    });
  });

  return client as AppRedisClient;
}

export function getRedisClient(): AppRedisClient {
  if (!defaultClient) {
    defaultClient = createRedisClient();
  }
  return defaultClient;
}

export async function connectRedis(
  client: AppRedisClient = getRedisClient()
): Promise<AppRedisClient> {
  if (!client.isOpen) {
    await client.connect();
  }
  return client;
}

export async function disconnectRedis(
  client: AppRedisClient | null = defaultClient
): Promise<void> {
  if (client && client.isOpen) {
    await client.close();
  }
  if (client === defaultClient) {
    defaultClient = null;
  }
}

export async function pingRedis(client: AppRedisClient = getRedisClient()): Promise<boolean> {
  try {
    if (!client.isOpen) {
      return false;
    }
    const response = await client.ping();
    return response === 'PONG';
  } catch {
    return false;
  }
}
