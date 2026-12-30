import { NextFunction, Request, RequestHandler, Response } from 'express';
import { AccessTokenPayload } from '../types/auth.type';
import { UnauthorizedError } from '../utils/errors';
import { verifyAccessToken } from '../utils/jwt';

export type SessionChecker = (familyId: string) => Promise<boolean>;

function authenticate(req: Request, secret?: string): AccessTokenPayload {
  const match = req.header('authorization')?.match(/^Bearer\s+(.+)$/i);
  const token = match?.[1]?.trim();
  if (!token) {
    throw new UnauthorizedError();
  }
  return verifyAccessToken(token, secret);
}

export function createAuthMiddleware(
  isSessionActive: SessionChecker,
  secret?: string
): RequestHandler {
  return async (req: Request, _res: Response, next: NextFunction): Promise<void> => {
    try {
      const payload = authenticate(req, secret);
      if (!(await isSessionActive(payload.familyId))) {
        throw new UnauthorizedError();
      }
      req.user = payload;
    } catch (err: unknown) {
      next(err);
      return;
    }
    next();
  };
}
