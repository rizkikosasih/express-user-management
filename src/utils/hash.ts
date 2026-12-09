import * as bcrypt from 'bcrypt';
import { getEnv } from '../config/env';

export async function hashPassword(plainText: string, rounds?: number): Promise<string> {
  const effectiveRounds = rounds ?? getEnv().BCRYPT_ROUNDS;
  return bcrypt.hash(plainText, effectiveRounds);
}

export async function verifyPassword(plainText: string, hash: string): Promise<boolean> {
  return bcrypt.compare(plainText, hash);
}
