import { AppRedisClient } from '../utils/redis';

const REFRESH_KEY_PREFIX = 'auth:refresh:';
const FAMILY_KEY_PREFIX = 'auth:family:';

const ROTATE_SCRIPT = `
local active = redis.call('GET', KEYS[2])
if active == ARGV[1] and redis.call('GET', KEYS[1]) == ARGV[3] then
  redis.call('DEL', KEYS[1])
  redis.call('SET', KEYS[3], ARGV[3], 'EX', ARGV[4])
  redis.call('SET', KEYS[2], ARGV[2], 'EX', ARGV[4])
  return 1
end
if active then
  redis.call('DEL', ARGV[5] .. active)
end
redis.call('DEL', KEYS[1], KEYS[2])
return 0
`;

function serializeSession(userId: number, familyId: string): string {
  return JSON.stringify({ userId, familyId });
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
    const payload = serializeSession(userId, familyId);
    await this.redis
      .multi()
      .set(this.refreshKey(jti), payload, { EX: ttlSeconds })
      .set(this.familyKey(familyId), jti, { EX: ttlSeconds })
      .exec();
  }

  private async getActiveFamilyJti(familyId: string): Promise<string | null> {
    return this.redis.get(this.familyKey(familyId));
  }

  async rotateRefreshSession(
    oldJti: string,
    newJti: string,
    familyId: string,
    userId: number,
    ttlSeconds: number
  ): Promise<boolean> {
    const rotated = await this.redis.eval(ROTATE_SCRIPT, {
      keys: [this.refreshKey(oldJti), this.familyKey(familyId), this.refreshKey(newJti)],
      arguments: [
        oldJti,
        newJti,
        serializeSession(userId, familyId),
        String(ttlSeconds),
        REFRESH_KEY_PREFIX
      ]
    });
    return rotated === 1;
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
