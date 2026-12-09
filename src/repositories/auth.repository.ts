import { AppRedisClient } from '../utils/redis';

export interface RefreshSessionRecord {
  userId: number;
  familyId: string;
}

const REFRESH_KEY_PREFIX = 'auth:refresh:';
const FAMILY_KEY_PREFIX = 'auth:family:';

function isValidSessionRecord(value: unknown): value is RefreshSessionRecord {
  if (typeof value !== 'object' || value === null) {
    return false;
  }
  const candidate = value as Record<string, unknown>;
  return (
    typeof candidate.userId === 'number' &&
    Number.isInteger(candidate.userId) &&
    candidate.userId > 0 &&
    typeof candidate.familyId === 'string' &&
    candidate.familyId.length > 0
  );
}

export class AuthRepository {
  constructor(private readonly redis: AppRedisClient) {}

  private refreshKey(jti: string): string {
    return `${REFRESH_KEY_PREFIX}${jti}`;
  }

  private familyKey(familyId: string): string {
    return `${FAMILY_KEY_PREFIX}${familyId}`;
  }

  async saveRefreshSession(
    jti: string,
    familyId: string,
    userId: number,
    ttlSeconds: number
  ): Promise<void> {
    const payload = JSON.stringify({ userId, familyId });
    await this.redis
      .multi()
      .set(this.refreshKey(jti), payload, { EX: ttlSeconds })
      .set(this.familyKey(familyId), jti, { EX: ttlSeconds })
      .exec();
  }

  async getRefreshSession(jti: string): Promise<RefreshSessionRecord | null> {
    const raw = await this.redis.get(this.refreshKey(jti));
    if (!raw) {
      return null;
    }

    try {
      const parsed: unknown = JSON.parse(raw);
      return isValidSessionRecord(parsed) ? parsed : null;
    } catch {
      return null;
    }
  }

  async getActiveFamilyJti(familyId: string): Promise<string | null> {
    return this.redis.get(this.familyKey(familyId));
  }

  async rotateRefreshSession(
    oldJti: string,
    newJti: string,
    familyId: string,
    userId: number,
    ttlSeconds: number
  ): Promise<void> {
    const payload = JSON.stringify({ userId, familyId });
    await this.redis
      .multi()
      .del(this.refreshKey(oldJti))
      .set(this.refreshKey(newJti), payload, { EX: ttlSeconds })
      .set(this.familyKey(familyId), newJti, { EX: ttlSeconds })
      .exec();
  }

  async revokeSession(jti: string, familyId: string): Promise<void> {
    await this.redis.multi().del(this.refreshKey(jti)).del(this.familyKey(familyId)).exec();
  }

  async revokeFamily(familyId: string): Promise<void> {
    const activeJti = await this.getActiveFamilyJti(familyId);
    const tx = this.redis.multi().del(this.familyKey(familyId));
    if (activeJti) {
      tx.del(this.refreshKey(activeJti));
    }
    await tx.exec();
  }
}
