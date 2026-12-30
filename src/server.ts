import 'dotenv/config';
import http from 'http';
import { createApp } from './app';
import { loadEnv } from './config/env';
import prisma, { disconnectPrisma, initPrisma } from './prisma/client';
import { logger } from './utils/logger';
import { AppRedisClient, connectRedis, disconnectRedis, getRedisClient } from './utils/redis';

function closeHttpServer(server: http.Server): Promise<void> {
  return new Promise((resolve, reject) => {
    server.close((err) => {
      if (err) {
        reject(err);
        return;
      }
      resolve();
    });
  });
}

function registerShutdownHandlers(server: http.Server, redis: AppRedisClient): void {
  let shuttingDown = false;

  const shutdown = async (signal: string): Promise<void> => {
    if (shuttingDown) {
      return;
    }
    shuttingDown = true;
    logger.info('Shutting down HTTP server', { signal });

    try {
      await closeHttpServer(server);
      await disconnectRedis(redis);
      await disconnectPrisma(prisma);
      process.exit(0);
    } catch (err: unknown) {
      logger.error('Error during graceful shutdown', {
        error: err instanceof Error ? err.message : String(err)
      });
      process.exit(1);
    }
  };

  process.once('SIGINT', () => {
    void shutdown('SIGINT');
  });
  process.once('SIGTERM', () => {
    void shutdown('SIGTERM');
  });
}

async function bootstrap(): Promise<void> {
  const env = loadEnv();
  await initPrisma(prisma);
  const redis = await connectRedis(getRedisClient());

  const app = createApp({ prisma, redis, env });
  const server = app.listen(env.PORT, (err?: Error) => {
    if (err) {
      logger.error('Failed to bind HTTP port', { port: env.PORT, error: err.message });
      process.exit(1);
    }
    logger.info('Backend HTTP server listening', {
      port: env.PORT,
      nodeEnv: env.NODE_ENV
    });
  });

  registerShutdownHandlers(server, redis);
}

void bootstrap().catch(async (err: unknown) => {
  logger.error('Failed to start backend server', {
    error: err instanceof Error ? err.message : String(err)
  });
  await disconnectRedis().catch(() => undefined);
  await disconnectPrisma(prisma).catch(() => undefined);
  process.exit(1);
});
