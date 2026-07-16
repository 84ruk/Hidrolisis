import { Injectable, Logger } from '@nestjs/common';
import { AuditLog, Prisma } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { AuditQueryDto } from './dto/audit-query.dto';
import { sanitizeForLogDeep } from '../common/utils/sanitize-log';
import { resolveDeviceTenantWhere } from '../common/utils/reactor-tenant.utils';

export type AuditActor = {
  id: string;
  email: string;
  role: string;
  tenantId?: string | null;
};

export type AuditLogInput = {
  actor?: AuditActor | null;
  action: string;
  entity?: string;
  entityId?: string;
  metadata?: Record<string, unknown> | null;
  ipAddress?: string | null;
  userAgent?: string | null;
};

@Injectable()
export class AuditService {
  private readonly logger = new Logger(AuditService.name);

  constructor(private readonly prisma: PrismaService) {}

  async log(input: AuditLogInput): Promise<void> {
    try {
      const metadataValue =
        input.metadata === undefined
          ? undefined
          : input.metadata === null
            ? Prisma.DbNull
            : (input.metadata as Prisma.InputJsonValue);

      await this.prisma.auditLog.create({
        data: {
          actorId:    input.actor?.id    ?? null,
          actorEmail: input.actor?.email ?? null,
          actorRole:  input.actor?.role  ?? null,
          action:     input.action,
          entity:     input.entity   ?? null,
          entityId:   input.entityId ?? null,
          metadata:   metadataValue,
          ipAddress:  input.ipAddress ?? null,
          userAgent:  input.userAgent ?? null,
          tenantId:   input.actor?.tenantId ?? null,
        },
      });

      // Log a consola con campos sensibles redactados
      // (los datos completos quedan en DB según política de auditoría)
      const safeMetadata = input.metadata
        ? sanitizeForLogDeep(input.metadata as Record<string, unknown>)
        : undefined;
      this.logger.debug(
        `[AUDIT] ${input.action}` +
          (input.entityId ? ` id=${input.entityId}` : '') +
          (safeMetadata ? ` meta=${JSON.stringify(safeMetadata)}` : ''),
      );
    } catch (err) {
      const message = err instanceof Error ? err.message : 'unknown error';
      this.logger.error(`Failed to write audit log: ${message}`);
    }
  }

  async findAll(
    query: AuditQueryDto,
    tenantFilter?: string,
  ): Promise<{ data: AuditLog[]; total: number }> {
    const page = query.page ?? 1;
    const limit = query.limit ?? 50;

    const tenantWhere = resolveDeviceTenantWhere(tenantFilter);

    const where: Prisma.AuditLogWhereInput = {
      ...tenantWhere,
      ...(query.action && { action: query.action }),
      ...(query.entity && { entity: query.entity }),
      ...(query.entityId && { entityId: query.entityId }),
      ...(query.actorId && { actorId: query.actorId }),
      ...(query.actorEmail && { actorEmail: query.actorEmail }),
    };

    if (query.from || query.to) {
      where.createdAt = {
        ...(query.from && { gte: new Date(query.from) }),
        ...(query.to && { lte: new Date(query.to) }),
      };
    }

    const [data, total] = await Promise.all([
      this.prisma.auditLog.findMany({
        where,
        orderBy: { createdAt: 'desc' },
        skip: (page - 1) * limit,
        take: limit,
      }),
      this.prisma.auditLog.count({ where }),
    ]);

    return { data, total };
  }
}
