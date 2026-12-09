import { EnvConfig, getEnv } from '../config/env';
import { AuthRepository } from '../repositories/auth.repository';
import { UserRepository } from '../repositories/user.repository';
import { AuthSessionResult, RefreshTokenPayload } from '../types/auth.type';
import { AuthUserRecord, PublicUser } from '../types/user.type';
import { UnauthorizedError } from '../utils/errors';
import { verifyPassword } from '../utils/hash';
import {
  generateAccessToken,
  generateRefreshToken,
  REFRESH_TOKEN_TTL_SECONDS,
  verifyRefreshToken
} from '../utils/jwt';

const INVALID_CREDENTIALS_MESSAGE = 'username atau password salah';

function toPublicUser(record: AuthUserRecord): PublicUser {
  return {
    id: record.id,
    username: record.username,
    name: record.name,
    role: record.role,
    created_by: record.created_by,
    updated_by: record.updated_by,
    created_at: record.created_at,
    updated_at: record.updated_at,
    deleted_at: record.deleted_at
  };
}

export class AuthService {
  constructor(
    private readonly userRepository: UserRepository,
    private readonly authRepository: AuthRepository,
    private readonly env?: EnvConfig
  ) {}

  private getConfig(): EnvConfig {
    return this.env ?? getEnv();
  }

  async login(username: string, password: string): Promise<AuthSessionResult> {
    const authUser = await this.userRepository.findAuthByUsername(username);
    if (!authUser) {
      throw new UnauthorizedError(INVALID_CREDENTIALS_MESSAGE);
    }

    const validPassword = await verifyPassword(password, authUser.password_hash);
    if (!validPassword) {
      throw new UnauthorizedError(INVALID_CREDENTIALS_MESSAGE);
    }

    const user = toPublicUser(authUser);
    const config = this.getConfig();
    const access = generateAccessToken(
      { id: user.id, username: user.username, role: user.role },
      config.JWT_SECRET
    );
    const refresh = generateRefreshToken({ userId: user.id }, config.JWT_REFRESH_SECRET);

    await this.authRepository.saveRefreshSession(
      refresh.jti,
      refresh.familyId,
      user.id,
      REFRESH_TOKEN_TTL_SECONDS
    );

    return {
      token: access.token,
      expiredAt: access.expiredAt,
      user,
      refreshToken: refresh.token
    };
  }

  private async verifyActiveSession(payload: RefreshTokenPayload): Promise<PublicUser> {
    const session = await this.authRepository.getRefreshSession(payload.jti);
    if (!session) {
      const activeFamilyJti = await this.authRepository.getActiveFamilyJti(payload.familyId);
      if (activeFamilyJti) {
        await this.authRepository.revokeFamily(payload.familyId);
      }
      throw new UnauthorizedError();
    }

    if (session.userId !== payload.userId || session.familyId !== payload.familyId) {
      await this.authRepository.revokeFamily(payload.familyId);
      throw new UnauthorizedError();
    }

    const user = await this.userRepository.findActiveById(payload.userId);
    if (!user) {
      await this.authRepository.revokeFamily(payload.familyId);
      throw new UnauthorizedError();
    }

    return user;
  }

  async refresh(refreshToken: string | undefined): Promise<AuthSessionResult> {
    if (!refreshToken || refreshToken.trim().length === 0) {
      throw new UnauthorizedError();
    }

    const config = this.getConfig();
    const payload = verifyRefreshToken(refreshToken.trim(), config.JWT_REFRESH_SECRET);
    const user = await this.verifyActiveSession(payload);

    const access = generateAccessToken(
      { id: user.id, username: user.username, role: user.role },
      config.JWT_SECRET
    );
    const nextRefresh = generateRefreshToken(
      { userId: user.id, familyId: payload.familyId },
      config.JWT_REFRESH_SECRET
    );

    await this.authRepository.rotateRefreshSession(
      payload.jti,
      nextRefresh.jti,
      payload.familyId,
      user.id,
      REFRESH_TOKEN_TTL_SECONDS
    );

    return {
      token: access.token,
      expiredAt: access.expiredAt,
      user,
      refreshToken: nextRefresh.token
    };
  }

  async logout(refreshToken: string | undefined): Promise<void> {
    if (!refreshToken || refreshToken.trim().length === 0) {
      return;
    }

    let payload: RefreshTokenPayload;
    try {
      payload = verifyRefreshToken(refreshToken.trim(), this.getConfig().JWT_REFRESH_SECRET);
    } catch {
      return;
    }

    await this.authRepository.revokeSession(payload.jti, payload.familyId);
  }
}
