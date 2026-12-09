import { NextFunction, Request, RequestHandler, Response } from 'express';
import { z } from 'zod';
import { ValidationError } from '../utils/errors';
import { formatZodErrors } from '../utils/validation';

export interface ValidationSchemas {
  body?: z.ZodType;
  query?: z.ZodType;
  params?: z.ZodType;
}

export function validateRequest(schemas: ValidationSchemas): RequestHandler {
  return (req: Request, _res: Response, next: NextFunction): void => {
    const errors: Record<string, string> = {};
    const validated: { body?: unknown; query?: unknown; params?: unknown } = {
      ...(req.validated ?? {})
    };

    if (schemas.params) {
      const parsed = schemas.params.safeParse(req.params);
      if (!parsed.success) {
        Object.assign(errors, formatZodErrors(parsed.error));
      } else {
        validated.params = parsed.data;
      }
    }

    if (schemas.query) {
      const parsed = schemas.query.safeParse(req.query);
      if (!parsed.success) {
        Object.assign(errors, formatZodErrors(parsed.error));
      } else {
        validated.query = parsed.data;
      }
    }

    if (schemas.body) {
      const rawBody = req.body !== undefined ? req.body : {};
      const parsed = schemas.body.safeParse(rawBody);
      if (!parsed.success) {
        Object.assign(errors, formatZodErrors(parsed.error));
      } else {
        validated.body = parsed.data;
        req.body = parsed.data;
      }
    }

    if (Object.keys(errors).length > 0) {
      next(new ValidationError(errors));
      return;
    }

    req.validated = validated;
    next();
  };
}
