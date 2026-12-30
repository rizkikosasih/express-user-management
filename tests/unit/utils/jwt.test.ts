import { Role } from '../../../src/generated/prisma/client';
import jwt from 'jsonwebtoken';
import { afterEach, describe, expect, it } from 'vitest';
import { resetEnvCache } from '../../../src/config/env';
import { UnauthorizedError } from '../../../src/utils/errors';
import {
  ACCESS_TOKEN_TTL_SECONDS,
  generateAccessToken,
  generateRefreshToken,
  REFRESH_TOKEN_TTL_SECONDS,
  verifyAccessToken,
  verifyRefreshToken
} from '../../../src/utils/jwt';

const ACCESS_SECRET = 'access-secret-with-at-least-32-chars-01';
const REFRESH_SECRET = 'refresh-secret-with-at-least-32-chars-02';

describe('utils/jwt', () => {
  const originalEnv = { ...process.env };

  afterEach(() => {
    process.env = { ...originalEnv };
    resetEnvCache();
  });

  it('enforces 60m access token TTL and 7d refresh token TTL constants', () => {
    expect(ACCESS_TOKEN_TTL_SECONDS).toBe(3600);
    expect(REFRESH_TOKEN_TTL_SECONDS).toBe(604800);
  });

  it('signs and verifies access tokens with expected claims and expiration', () => {
    const beforeMs = Date.now();
    const { token, expiredAt } = generateAccessToken(
      { id: 12, username: 'alice_admin', role: Role.admin, familyId: 'f1' },
      ACCESS_SECRET
    );
    const afterMs = Date.now();

    const verified = verifyAccessToken(token, ACCESS_SECRET);
    expect(verified).toEqual({
      id: 12,
      username: 'alice_admin',
      role: Role.admin,
      familyId: 'f1'
    });

    const decoded = jwt.decode(token) as jwt.JwtPayload;
    expect(decoded.type).toBe('access');
    expect((decoded.exp ?? 0) - (decoded.iat ?? 0)).toBe(ACCESS_TOKEN_TTL_SECONDS);

    const expiredMs = new Date(expiredAt).getTime();
    expect(expiredMs).toBeGreaterThanOrEqual(beforeMs + ACCESS_TOKEN_TTL_SECONDS * 1000 - 1000);
    expect(expiredMs).toBeLessThanOrEqual(afterMs + ACCESS_TOKEN_TTL_SECONDS * 1000 + 1000);
  });

  it('signs and verifies refresh tokens with generated and explicit jti/familyId', () => {
    const generated = generateRefreshToken({ userId: 7 }, REFRESH_SECRET);
    expect(generated.jti).toMatch(/^[0-9a-f-]{36}$/i);
    expect(generated.familyId).toMatch(/^[0-9a-f-]{36}$/i);

    const verifiedGenerated = verifyRefreshToken(generated.token, REFRESH_SECRET);
    expect(verifiedGenerated).toEqual({
      userId: 7,
      jti: generated.jti,
      familyId: generated.familyId
    });

    const decoded = jwt.decode(generated.token) as jwt.JwtPayload;
    expect(decoded.type).toBe('refresh');
    expect((decoded.exp ?? 0) - (decoded.iat ?? 0)).toBe(REFRESH_TOKEN_TTL_SECONDS);

    const custom = generateRefreshToken(
      { userId: 9, jti: 'custom-jti-1', familyId: 'custom-family-1' },
      REFRESH_SECRET
    );
    expect(verifyRefreshToken(custom.token, REFRESH_SECRET)).toEqual({
      userId: 9,
      jti: 'custom-jti-1',
      familyId: 'custom-family-1'
    });
  });

  it('reads secrets from validated env when explicit secret argument is omitted', () => {
    Object.assign(process.env, {
      NODE_ENV: 'test',
      DATABASE_URL: 'mysql://user:pass@127.0.0.1:3306/user_management',
      REDIS_URL: 'redis://127.0.0.1:6379/1',
      JWT_SECRET: ACCESS_SECRET,
      JWT_REFRESH_SECRET: REFRESH_SECRET,
      CORS_ORIGIN: 'http://localhost:3040'
    });
    resetEnvCache();

    const access = generateAccessToken({
      id: 5,
      username: 'env_user',
      role: Role.user,
      familyId: 'f1'
    });
    expect(verifyAccessToken(access.token)).toEqual({
      id: 5,
      username: 'env_user',
      role: Role.user,
      familyId: 'f1'
    });

    const refresh = generateRefreshToken({ userId: 5 });
    expect(verifyRefreshToken(refresh.token)).toEqual({
      userId: 5,
      jti: refresh.jti,
      familyId: refresh.familyId
    });
  });

  it('rejects cross-secret token verification', () => {
    const access = generateAccessToken(
      { id: 1, username: 'admin', role: Role.admin, familyId: 'f1' },
      ACCESS_SECRET
    );
    const refresh = generateRefreshToken({ userId: 1 }, REFRESH_SECRET);

    expect(() => verifyAccessToken(access.token, REFRESH_SECRET)).toThrow(UnauthorizedError);
    expect(() => verifyRefreshToken(access.token, REFRESH_SECRET)).toThrow(UnauthorizedError);
    expect(() => verifyRefreshToken(refresh.token, ACCESS_SECRET)).toThrow(UnauthorizedError);
    expect(() => verifyAccessToken(refresh.token, ACCESS_SECRET)).toThrow(UnauthorizedError);
  });

  it('rejects wrong token type even when signed with the matching secret', () => {
    const refreshWithAccessSecret = jwt.sign(
      { sub: '1', jti: 'j1', familyId: 'f1', type: 'refresh' },
      ACCESS_SECRET,
      { expiresIn: 60 }
    );
    const accessWithRefreshSecret = jwt.sign(
      { sub: '1', username: 'alice', role: Role.admin, familyId: 'f1', type: 'access' },
      REFRESH_SECRET,
      { expiresIn: 60 }
    );

    expect(() => verifyAccessToken(refreshWithAccessSecret, ACCESS_SECRET)).toThrow(
      UnauthorizedError
    );
    expect(() => verifyRefreshToken(accessWithRefreshSecret, REFRESH_SECRET)).toThrow(
      UnauthorizedError
    );
  });

  it('rejects access tokens without a familyId or with an empty familyId', () => {
    const claims = { sub: '1', username: 'alice', role: Role.user, type: 'access' };
    const missingFamily = jwt.sign(claims, ACCESS_SECRET);
    const emptyFamily = jwt.sign({ ...claims, familyId: '' }, ACCESS_SECRET);

    expect(() => verifyAccessToken(missingFamily, ACCESS_SECRET)).toThrow(UnauthorizedError);
    expect(() => verifyAccessToken(emptyFamily, ACCESS_SECRET)).toThrow(UnauthorizedError);
  });

  it('rejects malformed, expired, or invalid-claim access and refresh tokens', () => {
    const invalidSubAccess = jwt.sign(
      { sub: '0', username: 'alice', role: Role.admin, familyId: 'f1', type: 'access' },
      ACCESS_SECRET
    );
    const invalidRoleAccess = jwt.sign(
      { sub: '1', username: 'alice', role: 'superadmin', familyId: 'f1', type: 'access' },
      ACCESS_SECRET
    );
    const missingUsernameAccess = jwt.sign(
      { sub: '1', role: Role.user, familyId: 'f1', type: 'access' },
      ACCESS_SECRET
    );
    const expiredAccess = jwt.sign(
      { sub: '1', username: 'alice', role: Role.user, familyId: 'f1', type: 'access' },
      ACCESS_SECRET,
      { expiresIn: -10 }
    );
    const stringPayloadToken = jwt.sign('raw-string-payload', ACCESS_SECRET);

    expect(() => verifyAccessToken(invalidSubAccess, ACCESS_SECRET)).toThrow(UnauthorizedError);
    expect(() => verifyAccessToken(invalidRoleAccess, ACCESS_SECRET)).toThrow(UnauthorizedError);
    expect(() => verifyAccessToken(missingUsernameAccess, ACCESS_SECRET)).toThrow(
      UnauthorizedError
    );
    expect(() => verifyAccessToken(expiredAccess, ACCESS_SECRET)).toThrow(UnauthorizedError);
    expect(() => verifyAccessToken(stringPayloadToken, ACCESS_SECRET)).toThrow(UnauthorizedError);
    expect(() => verifyAccessToken('not-a-jwt', ACCESS_SECRET)).toThrow(UnauthorizedError);

    const invalidSubRefresh = jwt.sign(
      { sub: '-5', jti: 'j1', familyId: 'f1', type: 'refresh' },
      REFRESH_SECRET
    );
    const missingJtiRefresh = jwt.sign(
      { sub: '2', familyId: 'f1', type: 'refresh' },
      REFRESH_SECRET
    );
    const missingFamilyRefresh = jwt.sign({ sub: '2', jti: 'j1', type: 'refresh' }, REFRESH_SECRET);
    const expiredRefresh = jwt.sign(
      { sub: '2', jti: 'j1', familyId: 'f1', type: 'refresh' },
      REFRESH_SECRET,
      { expiresIn: -5 }
    );

    expect(() => verifyRefreshToken(invalidSubRefresh, REFRESH_SECRET)).toThrow(UnauthorizedError);
    expect(() => verifyRefreshToken(missingJtiRefresh, REFRESH_SECRET)).toThrow(UnauthorizedError);
    expect(() => verifyRefreshToken(missingFamilyRefresh, REFRESH_SECRET)).toThrow(
      UnauthorizedError
    );
    expect(() => verifyRefreshToken(expiredRefresh, REFRESH_SECRET)).toThrow(UnauthorizedError);
    expect(() => verifyRefreshToken('bad-token', REFRESH_SECRET)).toThrow(UnauthorizedError);
  });
});
