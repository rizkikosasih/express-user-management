import { NextFunction, Request, RequestHandler, Response } from 'express';
import { hasPermission, Permission } from '../config/permissions';
import { ForbiddenError, UnauthorizedError } from '../utils/errors';

export interface AuthorizeOptions {
  anyPermission: Permission;
  ownPermission?: Permission;
  ownerParam?: string;
}

function resolveTargetId(req: Request, ownerParam: string): number {
  const validatedParams = req.validated?.params as Record<string, unknown> | undefined;
  const rawValue = validatedParams ? validatedParams[ownerParam] : req.params[ownerParam];
  return Number(rawValue);
}

export function authorize(options: AuthorizeOptions): RequestHandler {
  const ownerParam = options.ownerParam ?? 'id';

  return (req: Request, _res: Response, next: NextFunction): void => {
    if (!req.user) {
      next(new UnauthorizedError());
      return;
    }

    if (hasPermission(req.user.role, options.anyPermission)) {
      next();
      return;
    }

    if (options.ownPermission && hasPermission(req.user.role, options.ownPermission)) {
      const targetId = resolveTargetId(req, ownerParam);
      if (Number.isInteger(targetId) && targetId === req.user.id) {
        next();
        return;
      }
    }

    next(new ForbiddenError());
  };
}
