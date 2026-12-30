import { RequestHandler } from 'express';
import { rateLimit } from 'express-rate-limit';
import { getEnv } from '../config/env';

export interface RateLimiterOptions {
  windowMs?: number;
  max?: number;
}

export function createRateLimiter(options?: RateLimiterOptions): RequestHandler {
  const windowMs = options?.windowMs ?? getEnv().RATE_LIMIT_WINDOW_MS;
  const limit = options?.max ?? getEnv().RATE_LIMIT_MAX;

  return rateLimit({
    windowMs,
    limit,
    standardHeaders: 'draft-7',
    legacyHeaders: false,
    handler: (_req, res) => {
      res.status(429).json({
        message: 'Terlalu banyak permintaan, coba lagi nanti'
      });
    }
  });
}
