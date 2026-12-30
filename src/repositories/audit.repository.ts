import { Prisma, PrismaClient } from '../generated/prisma/client';
import { AuditAction } from '../types/user.type';

export interface CreateAuditLogInput {
  actorId: number;
  entity: string;
  entityId: number;
  action: AuditAction;
  before: Prisma.InputJsonValue | null;
  after: Prisma.InputJsonValue | null;
}

export class AuditRepository {
  constructor(private readonly prisma: PrismaClient) {}

  async create(input: CreateAuditLogInput, tx?: Prisma.TransactionClient): Promise<void> {
    const client = tx ?? this.prisma;
    await client.audit_logs.create({
      data: {
        actor_id: input.actorId,
        entity: input.entity,
        entity_id: input.entityId,
        action: input.action,
        before: input.before === null ? Prisma.JsonNull : input.before,
        after: input.after === null ? Prisma.JsonNull : input.after
      }
    });
  }
}
