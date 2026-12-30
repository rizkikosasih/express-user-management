import { Prisma } from '../generated/prisma/client';
import { AuditRepository } from '../repositories/audit.repository';
import { AuditAction } from '../types/user.type';

const SENSITIVE_KEYS = new Set<string>(['password', 'password_hash', 'confirm_password']);

export interface RecordAuditInput {
  actorId: number;
  entity: string;
  entityId: number;
  action: AuditAction;
  before: unknown;
  after: unknown;
}

export function sanitizeAuditSnapshot(value: unknown): Prisma.InputJsonValue | null {
  if (value === null || value === undefined) {
    return null;
  }
  if (value instanceof Date) {
    return value.toISOString();
  }
  if (typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean') {
    return value;
  }
  if (Array.isArray(value)) {
    return value.map((item) => sanitizeAuditSnapshot(item));
  }
  if (typeof value === 'object') {
    const sanitized: Record<string, Prisma.InputJsonValue | null> = {};
    for (const [key, entry] of Object.entries(value as Record<string, unknown>)) {
      if (SENSITIVE_KEYS.has(key.toLowerCase()) || entry === undefined) {
        continue;
      }
      sanitized[key] = sanitizeAuditSnapshot(entry);
    }
    return sanitized;
  }
  return String(value);
}

export class AuditService {
  constructor(private readonly auditRepository: AuditRepository) {}

  async record(input: RecordAuditInput, tx?: Prisma.TransactionClient): Promise<void> {
    await this.auditRepository.create(
      {
        actorId: input.actorId,
        entity: input.entity,
        entityId: input.entityId,
        action: input.action,
        before: sanitizeAuditSnapshot(input.before),
        after: sanitizeAuditSnapshot(input.after)
      },
      tx
    );
  }
}
