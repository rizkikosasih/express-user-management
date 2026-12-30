import { AppRedisClient } from '../utils/redis';

const REFRESH_KEY_PREFIX = 'auth:refresh:';
const FAMILY_KEY_PREFIX = 'auth:family:';
const USER_KEY_PREFIX = 'auth:user:';

const ROTATE_SCRIPT = `
local active = redis.call('GET', KEYS[2])
if active == ARGV[1] and redis.call('GET', KEYS[1]) == ARGV[3] then
  redis.call('DEL', KEYS[1])
  redis.call('SET', KEYS[3], ARGV[3], 'EX', ARGV[4])
  redis.call('SET', KEYS[2], ARGV[2], 'EX', ARGV[4])
  redis.call('ZADD', KEYS[4], ARGV[7], ARGV[6])
  redis.call('EXPIRE', KEYS[4], ARGV[4])
  return 1
end
if active then
  redis.call('DEL', ARGV[5] .. active)
end
redis.call('DEL', KEYS[1], KEYS[2])
redis.call('ZREM', KEYS[4], ARGV[6])
return 0
`;

const REVOKE_FAMILY_SCRIPT = `
local active = redis.call('GET', KEYS[1])
if active then
  redis.call('DEL', ARGV[2] .. active)
end
redis.call('DEL', KEYS[1])
redis.call('ZREM', KEYS[2], ARGV[1])
return 1
`;

const REVOKE_USER_SCRIPT = `
for _, family in ipairs(redis.call('ZRANGE', KEYS[1], 0, -1)) do
  if family ~= ARGV[1] then
    local active = redis.call('GET', ARGV[3] .. family)
    if active then
      redis.call('DEL', ARGV[2] .. active)
    end
    redis.call('DEL', ARGV[3] .. family)
    redis.call('ZREM', KEYS[1], family)
  end
end
return 1
`;

function serializeSession(userId: number, familyId: string): string {
  return JSON.stringify({ userId, familyId });
}

function expiryEpochSeconds(ttlSeconds: number): number {
  return Math.floor(Date.now() / 1000) + ttlSeconds;
}

export class AuthRepository {
  constructor(private readonly redis: AppRedisClient) {}

  private refreshKey(jti: string): string {
    return `${REFRESH_KEY_PREFIX}${jti}`;
  }

  private familyKey(familyId: string): string {
    return `${FAMILY_KEY_PREFIX}${familyId}`;
  }

  private userKey(userId: number): string {
    return `${USER_KEY_PREFIX}${userId}:families`;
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
      .zRemRangeByScore(this.userKey(userId), '-inf', expiryEpochSeconds(0))
      .zAdd(this.userKey(userId), { score: expiryEpochSeconds(ttlSeconds), value: familyId })
      .expire(this.userKey(userId), ttlSeconds)
      .exec();
  }

  async isFamilyActive(familyId: string): Promise<boolean> {
    return (await this.redis.exists(this.familyKey(familyId))) === 1;
  }

  async rotateRefreshSession(
    oldJti: string,
    newJti: string,
    familyId: string,
    userId: number,
    ttlSeconds: number
  ): Promise<boolean> {
    const rotated = await this.redis.eval(ROTATE_SCRIPT, {
      keys: [
        this.refreshKey(oldJti),
        this.familyKey(familyId),
        this.refreshKey(newJti),
        this.userKey(userId)
      ],
      arguments: [
        oldJti,
        newJti,
        serializeSession(userId, familyId),
        String(ttlSeconds),
        REFRESH_KEY_PREFIX,
        familyId,
        String(expiryEpochSeconds(ttlSeconds))
      ]
    });
    return rotated === 1;
  }

  async revokeFamily(familyId: string, userId: number): Promise<void> {
    await this.redis.eval(REVOKE_FAMILY_SCRIPT, {
      keys: [this.familyKey(familyId), this.userKey(userId)],
      arguments: [familyId, REFRESH_KEY_PREFIX]
    });
  }

  async revokeUserSessions(userId: number, keepFamilyId?: string): Promise<void> {
    await this.redis.eval(REVOKE_USER_SCRIPT, {
      keys: [this.userKey(userId)],
      arguments: [keepFamilyId ?? '', REFRESH_KEY_PREFIX, FAMILY_KEY_PREFIX]
    });
  }
}
