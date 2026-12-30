import { Prisma } from '../generated/prisma/client';
import { NextFunction, Request, Response } from 'express';
import { AppError, BadRequestError, ValidationError } from '../utils/errors';
import { createRequestLogger } from '../utils/logger';

function isMalformedJsonError(err: unknown): boolean {
  if (!(err instanceof SyntaxError)) {
    return false;
  }
  const candidate = err as SyntaxError & { status?: number; body?: unknown };
  return candidate.status === 400 && 'body' in candidate;
}

export function errorMiddleware(
  err: unknown,
  req: Request,
  res: Response,
  _next: NextFunction
): void {
  if (err instanceof ValidationError) {
    res.status(400).json({
      message: 'Invalid Input',
      validations: err.validations ?? {}
    });
    return;
  }

  if (err instanceof BadRequestError || isMalformedJsonError(err)) {
    res.status(400).json({ message: 'Bad Request' });
    return;
  }

  if (err instanceof AppError) {
    res.status(err.statusCode).json({ message: err.message });
    return;
  }

  if (err instanceof Prisma.PrismaClientKnownRequestError) {
    if (err.code === 'P2002') {
      res.status(409).json({ message: 'Username sudah digunakan' });
      return;
    }
    if (err.code === 'P2025') {
      res.status(404).json({ message: 'User tidak ditemukan' });
      return;
    }
  }

  const requestLogger = createRequestLogger(req.requestId ?? 'unknown');
  requestLogger.error('Unhandled application error', {
    error: err instanceof Error ? err.message : String(err),
    stack: err instanceof Error ? err.stack : undefined
  });

  res.status(500).json({ message: 'Internal Server Error' });
}
