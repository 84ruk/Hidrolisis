import {
  Injectable,
  Logger,
  NotFoundException,
  OnModuleDestroy,
  OnModuleInit,
} from '@nestjs/common';
import {
  OperationalAlert,
  OperationalAlertSeverity,
  OperationalAlertType,
  Prisma,
} from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { AlertQueryDto } from './dto/alert-query.dto';
import { ConfigService } from '@nestjs/config';
import {
  assertTenantAccessToOperationalAlert,
  buildOperationalAlertTenantWhere,
} from '../common/utils/reactor-tenant.utils';
import type { UserResponse } from '../users/users.service';

type RaiseAlertInput = {
  type: OperationalAlertType;
  severity: OperationalAlertSeverity;
  message: string;
  entity?: string | null;
  entityId?: string | null;
  metadata?: Record<string, unknown> | null;
  tenantId?: string | null;
};

const ALERT_THROTTLE_MS = 30_000;

const SEVERITY_RANK: Record<OperationalAlertSeverity, number> = {
  LOW: 1,
  MEDIUM: 2,
  HIGH: 3,
  CRITICAL: 4,
};

@Injectable()
export class AlertsService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(AlertsService.name);
  private readonly throttle = new Map<string, number>();
  private cleanupTimer?: NodeJS.Timeout;

  constructor(
    private readonly prisma: PrismaService,
    private readonly config: ConfigService,
  ) {}

  onModuleInit(): void {
    const intervalMs = this.getCleanupIntervalMs();
    this.cleanupTimer = setInterval(() => {
      void this.cleanupResolved();
    }, intervalMs);
    this.cleanupTimer.unref?.();
  }

  onModuleDestroy(): void {
    if (this.cleanupTimer) {
      clearInterval(this.cleanupTimer);
      this.cleanupTimer = undefined;
    }
  }

  async raise(input: RaiseAlertInput): Promise<OperationalAlert | null> {
    const key = `${input.type}:${input.entityId ?? 'global'}`;
    const now = Date.now();
    const last = this.throttle.get(key);
    if (last && now - last < ALERT_THROTTLE_MS) {
      return null;
    }
    this.throttle.set(key, now);

    const entity = input.entity ?? null;
    const entityId = input.entityId ?? null;
    const tenantId = await this.resolveTenantIdForRaise(input);
    const metadataValue =
      input.metadata === undefined
        ? undefined
        : input.metadata === null
          ? Prisma.DbNull
          : (input.metadata as Prisma.InputJsonValue);

    const existing = await this.prisma.operationalAlert.findFirst({
      where: {
        type: input.type,
        entity,
        entityId,
        resolvedAt: null,
      },
    });

    if (existing) {
      const nextSeverity =
        SEVERITY_RANK[input.severity] > SEVERITY_RANK[existing.severity]
          ? input.severity
          : existing.severity;

      return this.prisma.operationalAlert.update({
        where: { id: existing.id },
        data: {
          severity: nextSeverity,
          message: input.message,
          occurrences: { increment: 1 },
          lastSeenAt: new Date(),
          ...(existing.tenantId === null && tenantId !== null && { tenantId }),
          ...(metadataValue !== undefined && { metadata: metadataValue }),
        },
      });
    }

    return this.prisma.operationalAlert.create({
      data: {
        type: input.type,
        severity: input.severity,
        message: input.message,
        entity,
        entityId,
        tenantId,
        metadata: metadataValue ?? Prisma.DbNull,
        firstSeenAt: new Date(),
        lastSeenAt: new Date(),
      },
    });
  }

  async resolve(id: string, actor: UserResponse): Promise<OperationalAlert> {
    const alert = await this.prisma.operationalAlert.findUnique({ where: { id } });
    if (!alert) {
      throw new NotFoundException('Alert not found');
    }

    await assertTenantAccessToOperationalAlert(this.prisma, actor, alert);

    if (alert.resolvedAt) return alert;

    return this.prisma.operationalAlert.update({
      where: { id },
      data: {
        resolvedAt: new Date(),
        resolvedById: actor.id,
        resolvedByEmail: actor.email,
        resolvedByRole: actor.role,
      },
    });
  }

  async findAll(
    query: AlertQueryDto,
    tenantFilter?: string,
  ): Promise<{ data: OperationalAlert[]; total: number }> {
    const page = query.page ?? 1;
    const limit = query.limit ?? 50;

    const tenantWhere = await buildOperationalAlertTenantWhere(this.prisma, tenantFilter);

    const where: Prisma.OperationalAlertWhereInput = {
      ...tenantWhere,
      ...(query.type && { type: query.type }),
      ...(query.severity && { severity: query.severity }),
      ...(query.entity && { entity: query.entity }),
      ...(query.entityId && { entityId: query.entityId }),
    };

    if (query.resolved === true) {
      where.resolvedAt = { not: null };
    } else if (query.resolved === false) {
      where.resolvedAt = null;
    }

    if (query.from || query.to) {
      where.lastSeenAt = {
        ...(query.from && { gte: new Date(query.from) }),
        ...(query.to && { lte: new Date(query.to) }),
      };
    }

    const [data, total] = await Promise.all([
      this.prisma.operationalAlert.findMany({
        where,
        orderBy: { lastSeenAt: 'desc' },
        skip: (page - 1) * limit,
        take: limit,
      }),
      this.prisma.operationalAlert.count({ where }),
    ]);

    return { data, total };
  }

  private async resolveTenantIdForRaise(input: RaiseAlertInput): Promise<string | null> {
    if (input.tenantId !== undefined) {
      return input.tenantId;
    }

    if (input.entity === 'Device' && input.entityId) {
      const device = await this.prisma.device.findUnique({
        where: { deviceId: input.entityId },
        select: { tenantId: true },
      });
      return device?.tenantId ?? null;
    }

    return null;
  }

  private getRetentionDays(): number {
    const configured = this.config.get<number>('ALERT_RETENTION_DAYS');
    if (!configured || configured < 1) return 90;
    return configured;
  }

  private getCleanupIntervalMs(): number {
    const configured = this.config.get<number>('ALERT_CLEANUP_INTERVAL_MS');
    if (!configured || configured < 60_000) return 6 * 60 * 60 * 1000;
    return configured;
  }

  private async cleanupResolved(): Promise<void> {
    const retentionDays = this.getRetentionDays();
    const cutoff = new Date(Date.now() - retentionDays * 24 * 60 * 60 * 1000);

    try {
      const result = await this.prisma.operationalAlert.deleteMany({
        where: {
          resolvedAt: { not: null, lt: cutoff },
        },
      });
      if (result.count > 0) {
        this.logger.log(`Operational alerts cleaned: ${result.count}`);
      }
    } catch (err) {
      const message = err instanceof Error ? err.message : 'unknown error';
      this.logger.error(`Operational alerts cleanup failed: ${message}`);
    }
  }
}
