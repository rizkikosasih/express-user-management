import { NextFunction, Request, Response } from 'express';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { resetEnvCache } from '../../../src/config/env';
import { asyncHandler } from '../../../src/utils/async-handler';
import { hashPassword, verifyPassword } from '../../../src/utils/hash';
import { AppRedisClient, connectRedis, disconnectRedis, pingRedis } from '../../../src/utils/redis';

describe('utils/hash, async-handler, and redis helpers', () => {
  const originalEnv = { ...process.env };

  afterEach(() => {
    process.env = { ...originalEnv };
    resetEnvCache();
  });

  it('hashes and verifies passwords with explicit and env rounds', async () => {
    const hashed = await hashPassword('secret123', 4);
    expect(hashed).not.toBe('secret123');
    expect(await verifyPassword('secret123', hashed)).toBe(true);
    expect(await verifyPassword('wrongpass', hashed)).toBe(false);

    Object.assign(process.env, {
      NODE_ENV: 'test',
      DATABASE_URL: 'mysql://u:p@127.0.0.1:3306/user_management',
      REDIS_URL: 'redis://127.0.0.1:6379/1',
      JWT_SECRET: 'a'.repeat(32),
      JWT_REFRESH_SECRET: 'b'.repeat(32),
      CORS_ORIGIN: 'http://localhost:3040',
      BCRYPT_ROUNDS: '4'
    });
    resetEnvCache();

    const envHashed = await hashPassword('anotherSecret');
    expect(await verifyPassword('anotherSecret', envHashed)).toBe(true);
  });

  it('forwards rejected promises from asyncHandler to next', async () => {
    const failure = new Error('async route boom');
    const wrapped = asyncHandler(async () => {
      throw failure;
    });
    const next = vi.fn() as unknown as NextFunction;

    wrapped({} as Request, {} as Response, next);
    await new Promise<void>((resolve) => {
      setImmediate(resolve);
    });

    expect(next).toHaveBeenCalledWith(failure);
  });

  it('handles connectRedis, disconnectRedis, and pingRedis states cleanly', async () => {
    const connect = vi.fn().mockResolvedValue(undefined);
    const close = vi.fn().mockResolvedValue(undefined);
    const ping = vi.fn().mockResolvedValue('PONG');

    const closedClient = {
      isOpen: false,
      connect,
      close,
      ping
    } as unknown as AppRedisClient;

    await connectRedis(closedClient);
    expect(connect).toHaveBeenCalledTimes(1);
    expect(await pingRedis(closedClient)).toBe(false);
    await disconnectRedis(closedClient);
    expect(close).not.toHaveBeenCalled();

    const openClient = {
      isOpen: true,
      connect,
      close,
      ping
    } as unknown as AppRedisClient;

    await connectRedis(openClient);
    expect(connect).toHaveBeenCalledTimes(1);
    expect(await pingRedis(openClient)).toBe(true);
    await disconnectRedis(openClient);
    expect(close).toHaveBeenCalledTimes(1);

    const failingPingClient = {
      isOpen: true,
      ping: vi.fn().mockRejectedValue(new Error('conn reset'))
    } as unknown as AppRedisClient;
    expect(await pingRedis(failingPingClient)).toBe(false);
  });
});
