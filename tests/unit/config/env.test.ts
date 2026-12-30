import { afterEach, describe, expect, it } from 'vitest';
import { getEnv, loadEnv, resetEnvCache } from '../../../src/config/env';

const VALID_ENV: NodeJS.ProcessEnv = {
  NODE_ENV: 'test',
  PORT: '4000',
  DATABASE_URL: 'mysql://user:pass@127.0.0.1:3306/user_management',
  REDIS_URL: 'redis://127.0.0.1:6379/1',
  JWT_SECRET: 'a'.repeat(32),
  JWT_REFRESH_SECRET: 'b'.repeat(32),
  CORS_ORIGIN: 'http://localhost:3040, https://app.example.com',
  RATE_LIMIT_WINDOW_MS: '600000',
  RATE_LIMIT_MAX: '100',
  BCRYPT_ROUNDS: '10'
};

describe('config/env', () => {
  const originalEnv = { ...process.env };

  afterEach(() => {
    process.env = { ...originalEnv };
    resetEnvCache();
  });

  it('parses valid environment configuration with multiple origins and defaults', () => {
    const config = loadEnv({
      DATABASE_URL: 'mysql://user:pass@127.0.0.1:3306/user_management',
      REDIS_URL: 'rediss://127.0.0.1:6379/0',
      JWT_SECRET: 'a'.repeat(32),
      JWT_REFRESH_SECRET: 'b'.repeat(40),
      CORS_ORIGIN: 'http://localhost:3040, https://example.com'
    });

    expect(config).toEqual({
      NODE_ENV: 'development',
      PORT: 4000,
      DATABASE_URL: 'mysql://user:pass@127.0.0.1:3306/user_management',
      REDIS_URL: 'rediss://127.0.0.1:6379/0',
      JWT_SECRET: 'a'.repeat(32),
      JWT_REFRESH_SECRET: 'b'.repeat(40),
      CORS_ORIGIN: ['http://localhost:3040', 'https://example.com'],
      RATE_LIMIT_WINDOW_MS: 600000,
      RATE_LIMIT_MAX: 100,
      TRUST_PROXY_HOPS: 0,
      BCRYPT_ROUNDS: 10
    });
  });

  it('fails fast when JWT_SECRET is missing or shorter than 32 characters', () => {
    expect(() =>
      loadEnv({
        ...VALID_ENV,
        JWT_SECRET: ''
      })
    ).toThrow(/JWT_SECRET/);

    expect(() =>
      loadEnv({
        ...VALID_ENV,
        JWT_SECRET: 'short-secret-only-25-char'
      })
    ).toThrow(/JWT_SECRET minimal 32 karakter/);
  });

  it('fails fast when JWT_REFRESH_SECRET is missing or shorter than 32 characters', () => {
    expect(() =>
      loadEnv({
        ...VALID_ENV,
        JWT_REFRESH_SECRET: ''
      })
    ).toThrow(/JWT_REFRESH_SECRET/);

    expect(() =>
      loadEnv({
        ...VALID_ENV,
        JWT_REFRESH_SECRET: 'too-short-refresh-secret'
      })
    ).toThrow(/JWT_REFRESH_SECRET minimal 32 karakter/);
  });

  it('fails fast when JWT_SECRET equals JWT_REFRESH_SECRET', () => {
    const identicalSecret = 'x'.repeat(32);
    expect(() =>
      loadEnv({
        ...VALID_ENV,
        JWT_SECRET: identicalSecret,
        JWT_REFRESH_SECRET: identicalSecret
      })
    ).toThrow(/JWT_REFRESH_SECRET harus berbeda dari JWT_SECRET/);
  });

  it('fails fast on invalid DATABASE_URL', () => {
    expect(() =>
      loadEnv({
        ...VALID_ENV,
        DATABASE_URL: ''
      })
    ).toThrow(/DATABASE_URL/);

    expect(() =>
      loadEnv({
        ...VALID_ENV,
        DATABASE_URL: 'postgres://user:pass@127.0.0.1:5432/user_management'
      })
    ).toThrow(/DATABASE_URL harus memakai skema mysql:\/\//);
  });

  it('fails fast on invalid REDIS_URL', () => {
    expect(() =>
      loadEnv({
        ...VALID_ENV,
        REDIS_URL: ''
      })
    ).toThrow(/REDIS_URL/);

    expect(() =>
      loadEnv({
        ...VALID_ENV,
        REDIS_URL: 'http://127.0.0.1:6379'
      })
    ).toThrow(/REDIS_URL harus memakai skema redis:\/\/ atau rediss:\/\//);
  });

  it('fails fast on invalid CORS_ORIGIN', () => {
    expect(() =>
      loadEnv({
        ...VALID_ENV,
        CORS_ORIGIN: ''
      })
    ).toThrow(/CORS_ORIGIN/);

    expect(() =>
      loadEnv({
        ...VALID_ENV,
        CORS_ORIGIN: 'ftp://invalid.example.com'
      })
    ).toThrow(/CORS_ORIGIN harus berisi daftar URL http\/https yang valid/);

    expect(() =>
      loadEnv({
        ...VALID_ENV,
        CORS_ORIGIN: 'not-a-valid-url'
      })
    ).toThrow(/CORS_ORIGIN/);

    expect(() =>
      loadEnv({
        ...VALID_ENV,
        CORS_ORIGIN: ' , , '
      })
    ).toThrow(/CORS_ORIGIN/);
  });

  it('fails fast on invalid numeric bounds', () => {
    expect(() =>
      loadEnv({
        ...VALID_ENV,
        PORT: '70000'
      })
    ).toThrow(/PORT/);

    expect(() =>
      loadEnv({
        ...VALID_ENV,
        BCRYPT_ROUNDS: '3'
      })
    ).toThrow(/BCRYPT_ROUNDS/);
  });

  it('caches env in getEnv and clears cache via resetEnvCache', () => {
    Object.assign(process.env, VALID_ENV, { PORT: '4010' });
    resetEnvCache();

    const first = getEnv();
    expect(first.PORT).toBe(4010);

    process.env.PORT = '4020';
    const second = getEnv();
    expect(second.PORT).toBe(4010);

    resetEnvCache();
    const third = getEnv();
    expect(third.PORT).toBe(4020);
  });
});
