import { Role } from '../../../src/generated/prisma/client';
import { describe, expect, it, vi } from 'vitest';
import { EnvConfig } from '../../../src/config/env';
import { AuthRepository } from '../../../src/repositories/auth.repository';
import { UserRepository } from '../../../src/repositories/user.repository';
import { AuthService } from '../../../src/services/auth.service';
import { AuthUserRecord, PublicUser } from '../../../src/types/user.type';
import { UnauthorizedError } from '../../../src/utils/errors';
import { hashPassword } from '../../../src/utils/hash';
import {
  generateRefreshToken,
  REFRESH_TOKEN_TTL_SECONDS,
  verifyAccessToken,
  verifyRefreshToken
} from '../../../src/utils/jwt';

const TEST_ENV: EnvConfig = {
  NODE_ENV: 'test',
  PORT: 4000,
  DATABASE_URL: 'mysql://u:p@127.0.0.1:3306/user_management_test',
  REDIS_URL: 'redis://127.0.0.1:6379/1',
  JWT_SECRET: 'auth-service-test-access-secret-32ch',
  JWT_REFRESH_SECRET: 'auth-service-test-refresh-secret-32c',
  CORS_ORIGIN: ['http://localhost:3040'],
  RATE_LIMIT_WINDOW_MS: 600000,
  RATE_LIMIT_MAX: 100,
  TRUST_PROXY_HOPS: 0,
  BCRYPT_ROUNDS: 4
};

function buildPublicUser(overrides: Partial<PublicUser> = {}): PublicUser {
  return {
    id: 10,
    username: 'alice_user',
    name: 'Alice User',
    role: Role.user,
    created_by: 1,
    updated_by: null,
    created_at: new Date('2026-01-01T00:00:00.000Z'),
    updated_at: new Date('2026-01-01T00:00:00.000Z'),
    deleted_at: null,
    ...overrides
  };
}

function createMocks(): {
  userRepository: {
    findAuthByUsername: ReturnType<typeof vi.fn>;
    findActiveById: ReturnType<typeof vi.fn>;
  };
  authRepository: {
    saveRefreshSession: ReturnType<typeof vi.fn>;
    getRefreshSession: ReturnType<typeof vi.fn>;
    getActiveFamilyJti: ReturnType<typeof vi.fn>;
    rotateRefreshSession: ReturnType<typeof vi.fn>;
    revokeSession: ReturnType<typeof vi.fn>;
    revokeFamily: ReturnType<typeof vi.fn>;
  };
  service: AuthService;
} {
  const userRepository = {
    findAuthByUsername: vi.fn(),
    findActiveById: vi.fn()
  };
  const authRepository = {
    saveRefreshSession: vi.fn().mockResolvedValue(undefined),
    getRefreshSession: vi.fn(),
    getActiveFamilyJti: vi.fn(),
    rotateRefreshSession: vi.fn().mockResolvedValue(undefined),
    revokeSession: vi.fn().mockResolvedValue(undefined),
    revokeFamily: vi.fn().mockResolvedValue(undefined)
  };
  const service = new AuthService(
    userRepository as unknown as UserRepository,
    authRepository as unknown as AuthRepository,
    TEST_ENV
  );
  return { userRepository, authRepository, service };
}

describe('services/auth.service', () => {
  it('logs in valid user, strips password_hash, and persists refresh session with 7d TTL', async () => {
    const { userRepository, authRepository, service } = createMocks();
    const passwordHash = await hashPassword('password123', 4);
    const authRecord: AuthUserRecord = {
      ...buildPublicUser({ id: 3, username: 'admin_main', role: Role.admin }),
      password_hash: passwordHash
    };
    userRepository.findAuthByUsername.mockResolvedValue(authRecord);

    const result = await service.login('admin_main', 'password123');

    expect('password_hash' in result.user).toBe(false);
    expect(result.user.id).toBe(3);
    expect(result.user.username).toBe('admin_main');

    const accessClaims = verifyAccessToken(result.token, TEST_ENV.JWT_SECRET);
    expect(accessClaims).toEqual({ id: 3, username: 'admin_main', role: Role.admin });

    const refreshClaims = verifyRefreshToken(result.refreshToken, TEST_ENV.JWT_REFRESH_SECRET);
    expect(refreshClaims.userId).toBe(3);
    expect(authRepository.saveRefreshSession).toHaveBeenCalledWith(
      refreshClaims.jti,
      refreshClaims.familyId,
      3,
      REFRESH_TOKEN_TTL_SECONDS
    );
  });

  it('rejects login when user is not found or password does not match', async () => {
    const { userRepository, authRepository, service } = createMocks();
    userRepository.findAuthByUsername.mockResolvedValueOnce(null);

    await expect(service.login('missing_user', 'password123')).rejects.toThrow(
      new UnauthorizedError('username atau password salah')
    );

    const passwordHash = await hashPassword('correct123', 4);
    userRepository.findAuthByUsername.mockResolvedValueOnce({
      ...buildPublicUser(),
      password_hash: passwordHash
    });

    await expect(service.login('alice_user', 'wrongpass1')).rejects.toThrow(
      new UnauthorizedError('username atau password salah')
    );
    expect(authRepository.saveRefreshSession).not.toHaveBeenCalled();
  });

  it('rotates refresh token atomically while preserving familyId', async () => {
    const { userRepository, authRepository, service } = createMocks();
    const initial = generateRefreshToken(
      { userId: 10, jti: 'jti-old', familyId: 'fam-100' },
      TEST_ENV.JWT_REFRESH_SECRET
    );
    authRepository.getRefreshSession.mockResolvedValue({ userId: 10, familyId: 'fam-100' });
    userRepository.findActiveById.mockResolvedValue(buildPublicUser({ id: 10 }));

    const rotated = await service.refresh(initial.token);

    const nextClaims = verifyRefreshToken(rotated.refreshToken, TEST_ENV.JWT_REFRESH_SECRET);
    expect(nextClaims.familyId).toBe('fam-100');
    expect(nextClaims.jti).not.toBe('jti-old');
    expect(authRepository.rotateRefreshSession).toHaveBeenCalledWith(
      'jti-old',
      nextClaims.jti,
      'fam-100',
      10,
      REFRESH_TOKEN_TTL_SECONDS
    );
  });

  it('revokes entire session family when refresh token reuse is detected', async () => {
    const { authRepository, service } = createMocks();
    const reused = generateRefreshToken(
      { userId: 10, jti: 'jti-stale', familyId: 'fam-reuse' },
      TEST_ENV.JWT_REFRESH_SECRET
    );

    authRepository.getRefreshSession.mockResolvedValueOnce(null);
    authRepository.getActiveFamilyJti.mockResolvedValueOnce('jti-current');

    await expect(service.refresh(reused.token)).rejects.toThrow(UnauthorizedError);
    expect(authRepository.revokeFamily).toHaveBeenCalledWith('fam-reuse');
    expect(authRepository.rotateRefreshSession).not.toHaveBeenCalled();
  });

  it('rejects refresh without revoking family when neither jti nor family is active', async () => {
    const { authRepository, service } = createMocks();
    const expiredSessionToken = generateRefreshToken(
      { userId: 10, jti: 'jti-gone', familyId: 'fam-gone' },
      TEST_ENV.JWT_REFRESH_SECRET
    );

    authRepository.getRefreshSession.mockResolvedValueOnce(null);
    authRepository.getActiveFamilyJti.mockResolvedValueOnce(null);

    await expect(service.refresh(expiredSessionToken.token)).rejects.toThrow(UnauthorizedError);
    expect(authRepository.revokeFamily).not.toHaveBeenCalled();

    await expect(service.refresh(undefined)).rejects.toThrow(UnauthorizedError);
    await expect(service.refresh('   ')).rejects.toThrow(UnauthorizedError);
  });

  it('revokes family on session payload mismatch or soft-deleted user during refresh', async () => {
    const { userRepository, authRepository, service } = createMocks();
    const token = generateRefreshToken(
      { userId: 10, jti: 'jti-1', familyId: 'fam-1' },
      TEST_ENV.JWT_REFRESH_SECRET
    );

    authRepository.getRefreshSession.mockResolvedValueOnce({
      userId: 99,
      familyId: 'fam-1'
    });
    await expect(service.refresh(token.token)).rejects.toThrow(UnauthorizedError);
    expect(authRepository.revokeFamily).toHaveBeenCalledWith('fam-1');

    authRepository.revokeFamily.mockClear();
    authRepository.getRefreshSession.mockResolvedValueOnce({
      userId: 10,
      familyId: 'fam-1'
    });
    userRepository.findActiveById.mockResolvedValueOnce(null);

    await expect(service.refresh(token.token)).rejects.toThrow(UnauthorizedError);
    expect(authRepository.revokeFamily).toHaveBeenCalledWith('fam-1');
  });

  it('handles logout idempotently for missing, malformed, and valid refresh tokens', async () => {
    const { authRepository, service } = createMocks();

    await expect(service.logout(undefined)).resolves.toBeUndefined();
    await expect(service.logout('   ')).resolves.toBeUndefined();
    await expect(service.logout('invalid.token.value')).resolves.toBeUndefined();
    expect(authRepository.revokeSession).not.toHaveBeenCalled();

    const valid = generateRefreshToken(
      { userId: 10, jti: 'jti-out', familyId: 'fam-out' },
      TEST_ENV.JWT_REFRESH_SECRET
    );
    await service.logout(valid.token);
    expect(authRepository.revokeSession).toHaveBeenCalledWith('jti-out', 'fam-out');
  });
});
