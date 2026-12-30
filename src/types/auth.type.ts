import { Role } from '../generated/prisma/client';
import { PublicUser } from './user.type';

export interface AccessTokenPayload {
  id: number;
  username: string;
  role: Role;
  familyId: string;
}

export interface RefreshTokenPayload {
  userId: number;
  jti: string;
  familyId: string;
}

export interface AuthenticatedUser {
  id: number;
  username: string;
  role: Role;
  familyId: string;
}

export interface AuthTokenResponse {
  token: string;
  expiredAt: string;
  user: PublicUser;
}

export interface AuthSessionResult extends AuthTokenResponse {
  refreshToken: string;
}
