import { Prisma, Role } from '../../../src/generated/prisma/client';
import { EventEmitter } from 'events';
import { NextFunction, Request, Response } from 'express';
import { describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import { createAuthMiddleware } from '../../../src/middlewares/auth.middleware';
import { errorMiddleware } from '../../../src/middlewares/error.middleware';
import { authorize } from '../../../src/middlewares/rbac.middleware';
import { requestIdMiddleware } from '../../../src/middlewares/request-id.middleware';
import { validateRequest } from '../../../src/middlewares/validate.middleware';
import {
  AppError,
  BadRequestError,
  ConflictError,
  ForbiddenError,
  NotFoundError,
  UnauthorizedError,
  ValidationError
} from '../../../src/utils/errors';
import { generateAccessToken } from '../../../src/utils/jwt';

const ACCESS_SECRET = 'middleware-test-access-secret-32chars';
const ACCESS_CLAIMS = { id: 42, username: 'alice', role: Role.admin, familyId: 'fam-alice' };

interface MockResponse extends EventEmitter {
  statusCode: number;
  headers: Record<string, string>;
  body: unknown;
  status: ReturnType<typeof vi.fn>;
  json: ReturnType<typeof vi.fn>;
  setHeader: ReturnType<typeof vi.fn>;
}

function createMockRes(): MockResponse {
  const emitter = new EventEmitter() as MockResponse;
  emitter.statusCode = 200;
  emitter.headers = {};
  emitter.body = undefined;
  emitter.status = vi.fn((code: number) => {
    emitter.statusCode = code;
    return emitter;
  });
  emitter.json = vi.fn((payload: unknown) => {
    emitter.body = payload;
    return emitter;
  });
  emitter.setHeader = vi.fn((name: string, value: string) => {
    emitter.headers[name] = value;
  });
  return emitter;
}

function createMockReq(
  overrides: Partial<Request> = {},
  headers: Record<string, string> = {}
): Request {
  const normalizedHeaders: Record<string, string> = {};
  for (const [key, value] of Object.entries(headers)) {
    normalizedHeaders[key.toLowerCase()] = value;
  }

  return {
    method: 'GET',
    originalUrl: '/api/v1/users',
    ip: '127.0.0.1',
    params: {},
    query: {},
    body: {},
    requestId: 'req-123',
    header: (name: string) => normalizedHeaders[name.toLowerCase()],
    ...overrides
  } as unknown as Request;
}

describe('middlewares/auth-rbac-error', () => {
  describe('createAuthMiddleware', () => {
    it('rejects missing, malformed, and invalid Bearer tokens before checking the session', async () => {
      const isSessionActive = vi.fn().mockResolvedValue(true);
      const middleware = createAuthMiddleware(isSessionActive, ACCESS_SECRET);
      const res = createMockRes() as unknown as Response;

      for (const authorization of [
        undefined,
        'Basic abc123',
        'Bearer    ',
        'Bearer invalid.jwt.token'
      ]) {
        const req = createMockReq({}, authorization === undefined ? {} : { authorization });
        const next = vi.fn();

        await middleware(req, res, next);

        expect(next).toHaveBeenCalledTimes(1);
        expect(next.mock.calls[0]?.[0]).toBeInstanceOf(UnauthorizedError);
        expect(req.user).toBeUndefined();
      }
      expect(isSessionActive).not.toHaveBeenCalled();
    });

    it('attaches authenticated user for an active session', async () => {
      const isSessionActive = vi.fn().mockResolvedValue(true);
      const { token } = generateAccessToken(ACCESS_CLAIMS, ACCESS_SECRET);
      const req = createMockReq({}, { authorization: `bearer ${token}` });
      const next = vi.fn();

      await createAuthMiddleware(isSessionActive, ACCESS_SECRET)(
        req,
        createMockRes() as unknown as Response,
        next
      );

      expect(isSessionActive).toHaveBeenCalledWith(ACCESS_CLAIMS.familyId);
      expect(next).toHaveBeenCalledTimes(1);
      expect(next).toHaveBeenCalledWith();
      expect(req.user).toEqual(ACCESS_CLAIMS);
    });

    it('rejects a revoked session without attaching the authenticated user', async () => {
      const isSessionActive = vi.fn().mockResolvedValue(false);
      const { token } = generateAccessToken(ACCESS_CLAIMS, ACCESS_SECRET);
      const req = createMockReq({}, { authorization: `Bearer ${token}` });
      const next = vi.fn();

      await createAuthMiddleware(isSessionActive, ACCESS_SECRET)(
        req,
        createMockRes() as unknown as Response,
        next
      );

      expect(isSessionActive).toHaveBeenCalledWith(ACCESS_CLAIMS.familyId);
      expect(next).toHaveBeenCalledTimes(1);
      expect(next.mock.calls[0]?.[0]).toBeInstanceOf(UnauthorizedError);
      expect(req.user).toBeUndefined();
    });

    it('forwards session checker failures unchanged', async () => {
      const error = new Error('Session store unavailable');
      const isSessionActive = vi.fn().mockRejectedValue(error);
      const { token } = generateAccessToken(ACCESS_CLAIMS, ACCESS_SECRET);
      const req = createMockReq({}, { authorization: `Bearer ${token}` });
      const next = vi.fn();

      await createAuthMiddleware(isSessionActive, ACCESS_SECRET)(
        req,
        createMockRes() as unknown as Response,
        next
      );

      expect(next).toHaveBeenCalledTimes(1);
      expect(next.mock.calls[0]?.[0]).toBe(error);
      expect(req.user).toBeUndefined();
    });
  });

  describe('authorize middleware (FGAC)', () => {
    it('returns UnauthorizedError when req.user is missing', () => {
      const middleware = authorize({ anyPermission: 'users:list' });
      const next = vi.fn() as unknown as NextFunction;

      middleware(createMockReq(), createMockRes() as unknown as Response, next);
      expect(vi.mocked(next).mock.calls[0]?.[0]).toBeInstanceOf(UnauthorizedError);
    });

    it('allows admin with anyPermission regardless of resource id', () => {
      const middleware = authorize({
        anyPermission: 'users:read:any',
        ownPermission: 'users:read:own'
      });
      const req = createMockReq({
        user: { id: 1, username: 'admin', role: Role.admin, familyId: 'fam-admin' },
        params: { id: '99' }
      });
      const next = vi.fn() as unknown as NextFunction;

      middleware(req, createMockRes() as unknown as Response, next);
      expect(next).toHaveBeenCalledWith();
    });

    it('allows user with ownPermission on own id via validated params or raw params', () => {
      const middleware = authorize({
        anyPermission: 'users:read:any',
        ownPermission: 'users:read:own'
      });

      const reqValidated = createMockReq({
        user: { id: 15, username: 'regular', role: Role.user, familyId: 'fam-user' },
        validated: { params: { id: 15 } }
      });
      const nextValidated = vi.fn() as unknown as NextFunction;
      middleware(reqValidated, createMockRes() as unknown as Response, nextValidated);
      expect(nextValidated).toHaveBeenCalledWith();

      const reqRaw = createMockReq({
        user: { id: 15, username: 'regular', role: Role.user, familyId: 'fam-user' },
        params: { id: '15' }
      });
      const nextRaw = vi.fn() as unknown as NextFunction;
      middleware(reqRaw, createMockRes() as unknown as Response, nextRaw);
      expect(nextRaw).toHaveBeenCalledWith();
    });

    it('rejects user with 403 ForbiddenError on another user id or non-own permission', () => {
      const ownMiddleware = authorize({
        anyPermission: 'users:edit:any',
        ownPermission: 'users:edit:own',
        ownerParam: 'userId'
      });
      const reqOther = createMockReq({
        user: { id: 15, username: 'regular', role: Role.user, familyId: 'fam-user' },
        params: { userId: '16' }
      });
      const nextOther = vi.fn() as unknown as NextFunction;
      ownMiddleware(reqOther, createMockRes() as unknown as Response, nextOther);
      expect(vi.mocked(nextOther).mock.calls[0]?.[0]).toBeInstanceOf(ForbiddenError);

      const listMiddleware = authorize({ anyPermission: 'users:list' });
      const reqList = createMockReq({
        user: { id: 15, username: 'regular', role: Role.user, familyId: 'fam-user' }
      });
      const nextList = vi.fn() as unknown as NextFunction;
      listMiddleware(reqList, createMockRes() as unknown as Response, nextList);
      expect(vi.mocked(nextList).mock.calls[0]?.[0]).toBeInstanceOf(ForbiddenError);
    });
  });

  describe('requestIdMiddleware', () => {
    it('preserves valid X-Request-Id and logs completion on finish', () => {
      const req = createMockReq({}, { 'x-request-id': 'trace_abc-123' });
      const res = createMockRes();
      const next = vi.fn() as unknown as NextFunction;

      requestIdMiddleware(req, res as unknown as Response, next);

      expect(req.requestId).toBe('trace_abc-123');
      expect(res.headers['X-Request-Id']).toBe('trace_abc-123');
      expect(next).toHaveBeenCalledWith();

      res.emit('finish');
    });

    it('generates UUID when X-Request-Id is absent or invalid', () => {
      const req = createMockReq({}, { 'x-request-id': 'invalid request id with spaces!' });
      const res = createMockRes();
      const next = vi.fn() as unknown as NextFunction;

      requestIdMiddleware(req, res as unknown as Response, next);

      expect(req.requestId).toMatch(/^[0-9a-f-]{36}$/i);
      expect(res.headers['X-Request-Id']).toBe(req.requestId);
      expect(next).toHaveBeenCalledWith();
    });
  });

  describe('validateRequest', () => {
    it('validates params, query, and body and stores coerced values on req.validated', () => {
      const middleware = validateRequest({
        params: z.object({ id: z.coerce.number().int().positive() }),
        query: z.object({ page: z.coerce.number().int().default(1) }),
        body: z.object({ name: z.string().trim().min(4) })
      });

      const req = createMockReq({
        params: { id: '5' },
        query: {},
        body: { name: '  Alice  ' },
        validated: { params: { preserved: true } }
      });
      const next = vi.fn() as unknown as NextFunction;

      middleware(req, createMockRes() as unknown as Response, next);

      expect(next).toHaveBeenCalledWith();
      expect(req.validated).toEqual({
        params: { id: 5 },
        query: { page: 1 },
        body: { name: 'Alice' }
      });
      expect(req.body).toEqual({ name: 'Alice' });
    });

    it('collects errors across params, query, and undefined body into ValidationError', () => {
      const middleware = validateRequest({
        params: z.object({ id: z.coerce.number().int().positive() }),
        query: z.object({ limit: z.coerce.number().max(10) }),
        body: z.object({ username: z.string({ error: 'username wajib diisi' }) })
      });

      const req = createMockReq({
        params: { id: 'abc' },
        query: { limit: '50' },
        body: undefined
      });
      const next = vi.fn() as unknown as NextFunction;

      middleware(req, createMockRes() as unknown as Response, next);

      const err = vi.mocked(next).mock.calls[0]?.[0];
      expect(err).toBeInstanceOf(ValidationError);
      expect((err as ValidationError).validations).toHaveProperty('id');
      expect((err as ValidationError).validations).toHaveProperty('limit');
      expect((err as ValidationError).validations).toHaveProperty('username');
    });
  });

  describe('errorMiddleware', () => {
    const next = vi.fn() as unknown as NextFunction;

    it('handles ValidationError with 400 Invalid Input envelope', () => {
      const res = createMockRes();
      errorMiddleware(
        new ValidationError({ username: 'username wajib diisi' }),
        createMockReq(),
        res as unknown as Response,
        next
      );

      expect(res.statusCode).toBe(400);
      expect(res.body).toEqual({
        message: 'Invalid Input',
        validations: { username: 'username wajib diisi' }
      });
    });

    it('handles BadRequestError and malformed JSON SyntaxError with 400 Bad Request', () => {
      const resBad = createMockRes();
      errorMiddleware(new BadRequestError(), createMockReq(), resBad as unknown as Response, next);
      expect(resBad.statusCode).toBe(400);
      expect(resBad.body).toEqual({ message: 'Bad Request' });

      const syntaxErr = Object.assign(new SyntaxError('Unexpected token'), {
        status: 400,
        body: '{invalid'
      });
      const resJson = createMockRes();
      errorMiddleware(syntaxErr, createMockReq(), resJson as unknown as Response, next);
      expect(resJson.statusCode).toBe(400);
      expect(resJson.body).toEqual({ message: 'Bad Request' });
    });

    it('handles AppError subclasses with their HTTP status codes', () => {
      const cases: Array<{ error: AppError; status: number; message: string }> = [
        {
          error: new UnauthorizedError('username atau password salah'),
          status: 401,
          message: 'username atau password salah'
        },
        { error: new ForbiddenError(), status: 403, message: 'Forbidden' },
        { error: new NotFoundError(), status: 404, message: 'User tidak ditemukan' },
        { error: new ConflictError(), status: 409, message: 'Username sudah digunakan' }
      ];

      for (const item of cases) {
        const res = createMockRes();
        errorMiddleware(item.error, createMockReq(), res as unknown as Response, next);
        expect(res.statusCode).toBe(item.status);
        expect(res.body).toEqual({ message: item.message });
      }
    });

    it('maps Prisma P2002 to 409 and P2025 to 404, while other Prisma codes return 500', () => {
      const p2002 = new Prisma.PrismaClientKnownRequestError('Unique constraint failed', {
        code: 'P2002',
        clientVersion: '5.15.0'
      });
      const res2002 = createMockRes();
      errorMiddleware(p2002, createMockReq(), res2002 as unknown as Response, next);
      expect(res2002.statusCode).toBe(409);
      expect(res2002.body).toEqual({ message: 'Username sudah digunakan' });

      const p2025 = new Prisma.PrismaClientKnownRequestError('Record not found', {
        code: 'P2025',
        clientVersion: '5.15.0'
      });
      const res2025 = createMockRes();
      errorMiddleware(p2025, createMockReq(), res2025 as unknown as Response, next);
      expect(res2025.statusCode).toBe(404);
      expect(res2025.body).toEqual({ message: 'User tidak ditemukan' });

      const p2003 = new Prisma.PrismaClientKnownRequestError('Foreign key failed', {
        code: 'P2003',
        clientVersion: '5.15.0'
      });
      const res2003 = createMockRes();
      errorMiddleware(p2003, createMockReq(), res2003 as unknown as Response, next);
      expect(res2003.statusCode).toBe(500);
      expect(res2003.body).toEqual({ message: 'Internal Server Error' });
    });

    it('handles plain SyntaxError, unknown Error, and non-Error values as 500 without leaking details', () => {
      const resPlainSyntax = createMockRes();
      errorMiddleware(
        new SyntaxError('non-http syntax error'),
        createMockReq(),
        resPlainSyntax as unknown as Response,
        next
      );
      expect(resPlainSyntax.statusCode).toBe(500);
      expect(resPlainSyntax.body).toEqual({ message: 'Internal Server Error' });

      const resUnknown = createMockRes();
      errorMiddleware(
        new Error('sensitive SQL error detail'),
        createMockReq({ requestId: undefined as unknown as string }),
        resUnknown as unknown as Response,
        next
      );
      expect(resUnknown.statusCode).toBe(500);
      expect(resUnknown.body).toEqual({ message: 'Internal Server Error' });

      const resString = createMockRes();
      errorMiddleware('string failure', createMockReq(), resString as unknown as Response, next);
      expect(resString.statusCode).toBe(500);
      expect(resString.body).toEqual({ message: 'Internal Server Error' });
    });
  });
});
