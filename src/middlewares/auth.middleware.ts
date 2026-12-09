import { NextFunction, Request, RequestHandler, Response } from 'express';
import { UnauthorizedError } from '../utils/errors';
import { verifyAccessToken } from '../utils/jwt';

export function createAuthMiddleware(secret?: string): RequestHandler {
  return (req: Request, _res: Response, next: NextFunction): void => {
    const authHeader = req.header('authorization');
    if (!authHeader) {
      next(new UnauthorizedError());
      return;
    }

    const match = authHeader.match(/^Bearer\s+(.+)$/i);
    const token = match?.[1]?.trim();
    if (!token) {
      next(new UnauthorizedError());
      return;
    }

    try {
      const payload = verifyAccessToken(token, secret);
      req.user = {
        id: payload.id,
        username: payload.username,
        role: payload.role
      };
      next();
    } catch {
      next(new UnauthorizedError());
    }
  };
}

export const authMiddleware: RequestHandler = createAuthMiddleware();
