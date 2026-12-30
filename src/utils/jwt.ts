import crypto from 'crypto';
import jwt from 'jsonwebtoken';
import { Role } from '../generated/prisma/client';
import { getEnv } from '../config/env';
import { AccessTokenPayload, RefreshTokenPayload } from '../types/auth.type';
import { UnauthorizedError } from './errors';

export const ACCESS_TOKEN_TTL_SECONDS = 60 * 60;
export const REFRESH_TOKEN_TTL_SECONDS = 7 * 24 * 60 * 60;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

function isValidRole(value: unknown): value is Role {
  return value === Role.admin || value === Role.user;
}

export function generateAccessToken(
  payload: AccessTokenPayload,
  secret?: string
): { token: string; expiredAt: string } {
  const signingSecret = secret ?? getEnv().JWT_SECRET;
  const expiredAt = new Date(Date.now() + ACCESS_TOKEN_TTL_SECONDS * 1000).toISOString();
  const token = jwt.sign(
    {
      sub: String(payload.id),
      username: payload.username,
      role: payload.role,
      familyId: payload.familyId,
      type: 'access'
    },
    signingSecret,
    { expiresIn: ACCESS_TOKEN_TTL_SECONDS }
  );
  return { token, expiredAt };
}

export function verifyAccessToken(token: string, secret?: string): AccessTokenPayload {
  try {
    const verifySecret = secret ?? getEnv().JWT_SECRET;
    const decoded = jwt.verify(token, verifySecret);
    if (!isRecord(decoded) || decoded.type !== 'access') {
      throw new UnauthorizedError();
    }

    const id = Number(decoded.sub);
    if (!Number.isInteger(id) || id <= 0) {
      throw new UnauthorizedError();
    }

    if (
      typeof decoded.username !== 'string' ||
      typeof decoded.familyId !== 'string' ||
      decoded.familyId.length === 0 ||
      !isValidRole(decoded.role)
    ) {
      throw new UnauthorizedError();
    }

    return {
      id,
      username: decoded.username,
      role: decoded.role,
      familyId: decoded.familyId
    };
  } catch (err: unknown) {
    if (err instanceof UnauthorizedError) {
      throw err;
    }
    throw new UnauthorizedError();
  }
}

export function generateRefreshToken(
  input: { userId: number; familyId?: string; jti?: string },
  secret?: string
): { token: string; jti: string; familyId: string } {
  const signingSecret = secret ?? getEnv().JWT_REFRESH_SECRET;
  const jti = input.jti ?? crypto.randomUUID();
  const familyId = input.familyId ?? crypto.randomUUID();

  const token = jwt.sign(
    {
      sub: String(input.userId),
      jti,
      familyId,
      type: 'refresh'
    },
    signingSecret,
    { expiresIn: REFRESH_TOKEN_TTL_SECONDS }
  );

  return { token, jti, familyId };
}

export function verifyRefreshToken(token: string, secret?: string): RefreshTokenPayload {
  try {
    const verifySecret = secret ?? getEnv().JWT_REFRESH_SECRET;
    const decoded = jwt.verify(token, verifySecret);
    if (!isRecord(decoded) || decoded.type !== 'refresh') {
      throw new UnauthorizedError();
    }

    const userId = Number(decoded.sub);
    if (!Number.isInteger(userId) || userId <= 0) {
      throw new UnauthorizedError();
    }

    if (typeof decoded.jti !== 'string' || typeof decoded.familyId !== 'string') {
      throw new UnauthorizedError();
    }

    return {
      userId,
      jti: decoded.jti,
      familyId: decoded.familyId
    };
  } catch (err: unknown) {
    if (err instanceof UnauthorizedError) {
      throw err;
    }
    throw new UnauthorizedError();
  }
}
