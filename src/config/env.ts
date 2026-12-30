import { z } from 'zod';

function isHttpUrl(value: string): boolean {
  try {
    const parsed = new URL(value);
    return parsed.protocol === 'http:' || parsed.protocol === 'https:';
  } catch {
    return false;
  }
}

function requiredEnvString(name: string): z.ZodString {
  return z.string({
    error: (issue) =>
      issue.input === undefined ? `${name} wajib diisi` : `${name} harus berupa teks`
  });
}

const envSchema = z
  .object({
    NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
    PORT: z.coerce.number().int().min(1).max(65535).default(4000),
    DATABASE_URL: requiredEnvString('DATABASE_URL')
      .trim()
      .min(1, 'DATABASE_URL wajib diisi')
      .refine((val) => val.startsWith('mysql://'), 'DATABASE_URL harus memakai skema mysql://'),
    REDIS_URL: requiredEnvString('REDIS_URL')
      .trim()
      .min(1, 'REDIS_URL wajib diisi')
      .refine(
        (val) => val.startsWith('redis://') || val.startsWith('rediss://'),
        'REDIS_URL harus memakai skema redis:// atau rediss://'
      ),
    JWT_SECRET: requiredEnvString('JWT_SECRET').min(32, 'JWT_SECRET minimal 32 karakter'),
    JWT_REFRESH_SECRET: requiredEnvString('JWT_REFRESH_SECRET').min(
      32,
      'JWT_REFRESH_SECRET minimal 32 karakter'
    ),
    CORS_ORIGIN: requiredEnvString('CORS_ORIGIN')
      .trim()
      .min(1, 'CORS_ORIGIN wajib diisi')
      .transform((val) =>
        val
          .split(',')
          .map((item) => item.trim())
          .filter(Boolean)
      )
      .refine(
        (origins) => origins.length > 0 && origins.every(isHttpUrl),
        'CORS_ORIGIN harus berisi daftar URL http/https yang valid'
      ),
    RATE_LIMIT_WINDOW_MS: z.coerce.number().int().positive().default(600000),
    RATE_LIMIT_MAX: z.coerce.number().int().positive().default(100),
    TRUST_PROXY_HOPS: z.coerce.number().int().min(0).max(10).default(0),
    BCRYPT_ROUNDS: z.coerce.number().int().min(4).max(15).default(10)
  })
  .superRefine((data, ctx) => {
    if (data.JWT_SECRET === data.JWT_REFRESH_SECRET) {
      ctx.addIssue({
        code: 'custom',
        path: ['JWT_REFRESH_SECRET'],
        message: 'JWT_REFRESH_SECRET harus berbeda dari JWT_SECRET'
      });
    }
  });

export type EnvConfig = z.infer<typeof envSchema>;

let cachedEnv: EnvConfig | null = null;

export function loadEnv(rawEnv: NodeJS.ProcessEnv = process.env): EnvConfig {
  const result = envSchema.safeParse(rawEnv);
  if (!result.success) {
    const details = result.error.issues
      .map((issue) => `${issue.path.map(String).join('.') || 'env'}: ${issue.message}`)
      .join('; ');
    throw new Error(`Konfigurasi environment tidak valid: ${details}`);
  }
  return result.data;
}

export function getEnv(): EnvConfig {
  if (!cachedEnv) {
    cachedEnv = loadEnv(process.env);
  }
  return cachedEnv;
}

export function resetEnvCache(): void {
  cachedEnv = null;
}
