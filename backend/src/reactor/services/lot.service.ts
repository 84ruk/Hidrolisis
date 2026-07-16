import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { DeviceStatus, LotStatus } from '@prisma/client';
import { PrismaService } from '../../prisma/prisma.service';
import { CreateLotDto, CreateRecipeDto, LotQueryDto, UpdateLotStatusDto, UpdateRecipeDto } from '../dto/reactor.dto';
import { assertTenantAccess } from '../../common/utils/tenant.utils';
import { resolveDeviceIdInFilter, buildOperationalAlertTenantWhere } from '../../common/utils/reactor-tenant.utils';

export interface ReactorStats {
  devices: { online: number; stale: number; offline: number; updating: number; total: number };
  lots: { running: number; idle: number; total: number };
  activeAlarms: number;
  activeOperationalAlerts: number;
}

const ALLOWED_TRANSITIONS: Record<LotStatus, LotStatus[]> = {
  [LotStatus.IDLE]: [LotStatus.RUNNING, LotStatus.ABORTED],
  [LotStatus.RUNNING]: [LotStatus.COMPLETED, LotStatus.ABORTED],
  [LotStatus.COMPLETED]: [],
  [LotStatus.ABORTED]: [],
};

@Injectable()
export class LotService {
  constructor(private readonly prisma: PrismaService) {}

  // ── Recipes ──────────────────────────────────────────────

  createRecipe(dto: CreateRecipeDto, tenantId?: string) {
    return this.prisma.reactorRecipe.create({
      data: { ...dto, version: 1, isLatest: true, baseId: null, tenantId: tenantId ?? null },
    });
  }

  /**
   * Devuelve solo la versión más reciente de cada familia de recetas.
   */
  findAllRecipes(tenantId?: string) {
    return this.prisma.reactorRecipe.findMany({
      where: {
        isLatest: true,
        ...(tenantId !== undefined ? { tenantId } : {}),
      },
      orderBy: { createdAt: 'desc' },
    });
  }

  async findOneRecipe(id: string, tenantId?: string) {
    const recipe = await this.prisma.reactorRecipe.findUnique({ where: { id } });
    if (!recipe) throw new NotFoundException(`Recipe ${id} not found`);
    assertTenantAccess(recipe.tenantId, tenantId);
    return recipe;
  }

  /**
   * Historial de versiones de una receta (por id de cualquier versión de la familia).
   */
  async findRecipeHistory(id: string, tenantId?: string) {
    const recipe = await this.findOneRecipe(id, tenantId);
    const familyRoot = recipe.baseId ?? recipe.id;
    return this.prisma.reactorRecipe.findMany({
      where: { OR: [{ id: familyRoot }, { baseId: familyRoot }] },
      orderBy: { version: 'asc' },
    });
  }

  /**
   * Edita una receta.
   * - Si no tiene lotes asociados → edición in-place.
   * - Si ya tiene lotes → crea una nueva versión y marca la anterior como no-latest.
   */
  async updateRecipe(id: string, dto: UpdateRecipeDto, tenantId?: string) {
    const recipe = await this.findOneRecipe(id, tenantId);

    if (!recipe.isLatest) {
      throw new BadRequestException(
        `Recipe ${id} is version ${recipe.version} and no longer the latest. Edit the latest version instead.`,
      );
    }

    const lotsCount = await this.prisma.reactorLot.count({ where: { recipeId: id } });

    if (lotsCount === 0) {
      // Sin lotes: edición in-place
      return this.prisma.reactorRecipe.update({ where: { id }, data: dto });
    }

    // Con lotes: nueva versión inmutable
    const familyRoot = recipe.baseId ?? recipe.id;

    const [, newVersion] = await this.prisma.$transaction([
      // Marcar versión anterior como no-latest
      this.prisma.reactorRecipe.update({ where: { id }, data: { isLatest: false } }),
      // Crear nueva versión (hereda tenantId de la receta original)
      this.prisma.reactorRecipe.create({
        data: {
          baseId: familyRoot,
          version: recipe.version + 1,
          isLatest: true,
          tenantId: recipe.tenantId,
          name: dto.name ?? recipe.name,
          targetTempC: dto.targetTempC ?? recipe.targetTempC,
          pHMin: dto.pHMin ?? recipe.pHMin,
          pHMax: dto.pHMax ?? recipe.pHMax,
          reactionDurationMin: dto.reactionDurationMin ?? recipe.reactionDurationMin,
          inactivationTempC: dto.inactivationTempC ?? recipe.inactivationTempC,
          inactivationDurationMin: dto.inactivationDurationMin ?? recipe.inactivationDurationMin,
        },
      }),
    ]);

    return newVersion;
  }

  // ── Lots ─────────────────────────────────────────────────

  async createLot(dto: CreateLotDto, tenantId?: string) {
    const recipe = await this.findOneRecipe(dto.recipeId, tenantId);
    if (!recipe.isLatest) {
      throw new BadRequestException(
        `Recipe ${dto.recipeId} is not the latest version. Use the latest version to create a lot.`,
      );
    }
    return this.prisma.reactorLot.create({
      data: { recipeId: dto.recipeId, notes: dto.notes, tenantId: tenantId ?? null },
    });
  }

  async findAllLots(query: LotQueryDto = {}, tenantId?: string) {
    const page = query.page ?? 1;
    const limit = query.limit ?? 20;
    const where = {
      ...(query.status && { status: query.status }),
      ...(query.recipeId && { recipeId: query.recipeId }),
      ...(tenantId !== undefined ? { tenantId } : {}),
    };

    const [data, total] = await Promise.all([
      this.prisma.reactorLot.findMany({
        where,
        include: { recipe: true },
        orderBy: { createdAt: 'desc' },
        skip: (page - 1) * limit,
        take: limit,
      }),
      this.prisma.reactorLot.count({ where }),
    ]);

    return { data, total, page, limit };
  }

  async getStats(tenantId?: string): Promise<ReactorStats> {
    const tenantWhere = tenantId !== undefined ? { tenantId } : {};
    const alarmDeviceFilter = await resolveDeviceIdInFilter(this.prisma, tenantId);
    const operationalAlertFilter = await buildOperationalAlertTenantWhere(this.prisma, tenantId);
    const [deviceGroups, runningLots, idleLots, totalLots, activeAlarms, activeOperationalAlerts] =
      await Promise.all([
        this.prisma.device.groupBy({ by: ['status'], where: tenantWhere, _count: { id: true } }),
        this.prisma.reactorLot.count({ where: { status: LotStatus.RUNNING, ...tenantWhere } }),
        this.prisma.reactorLot.count({ where: { status: LotStatus.IDLE, ...tenantWhere } }),
        this.prisma.reactorLot.count({ where: tenantWhere }),
        this.prisma.reactorAlarm.count({
          where: { resolvedAt: null, ...alarmDeviceFilter },
        }),
        this.prisma.operationalAlert.count({
          where: { resolvedAt: null, ...operationalAlertFilter },
        }),
      ]);

    const deviceCounts = { online: 0, stale: 0, offline: 0, updating: 0, total: 0 };
    for (const g of deviceGroups) {
      const count = g._count.id;
      deviceCounts.total += count;
      if (g.status === DeviceStatus.ONLINE) deviceCounts.online = count;
      else if (g.status === DeviceStatus.STALE) deviceCounts.stale = count;
      else if (g.status === DeviceStatus.OFFLINE) deviceCounts.offline = count;
      else if (g.status === DeviceStatus.UPDATING) deviceCounts.updating = count;
    }

    return {
      devices: deviceCounts,
      lots: { running: runningLots, idle: idleLots, total: totalLots },
      activeAlarms,
      activeOperationalAlerts,
    };
  }

  async findOneLot(id: string, tenantId?: string) {
    const lot = await this.prisma.reactorLot.findUnique({
      where: { id },
      include: {
        recipe: true,
        telemetry: { orderBy: { timestamp: 'desc' }, take: 200 },
        alarms: { orderBy: { createdAt: 'desc' } },
      },
    });
    if (!lot) throw new NotFoundException(`Lot ${id} not found`);
    assertTenantAccess(lot.tenantId, tenantId);
    return lot;
  }

  async updateLotStatus(id: string, dto: UpdateLotStatusDto, tenantId?: string) {
    const lot = await this.prisma.reactorLot.findUnique({ where: { id } });
    if (!lot) throw new NotFoundException(`Lot ${id} not found`);
    assertTenantAccess(lot.tenantId, tenantId);

    const target = dto.status;
    const current = lot.status;

    if (target === current) {
      const idempotentPatch = this.buildIdempotentPatch(lot, target);
      if (!idempotentPatch) return lot;
      return this.prisma.reactorLot.update({
        where: { id },
        data: idempotentPatch,
      });
    }

    if (!this.isAllowedTransition(current, target)) {
      throw new BadRequestException(
        `Invalid status transition: ${current} → ${target}`,
      );
    }

    const updatePatch = this.buildTransitionPatch(lot, target);
    return this.prisma.reactorLot.update({
      where: { id },
      data: updatePatch,
    });
  }

  private isAllowedTransition(current: LotStatus, target: LotStatus): boolean {
    return ALLOWED_TRANSITIONS[current].includes(target);
  }

  private buildTransitionPatch(
    lot: { startedAt: Date | null },
    target: LotStatus,
  ): { status: LotStatus; startedAt?: Date; completedAt?: Date } {
    const patch: { status: LotStatus; startedAt?: Date; completedAt?: Date } = { status: target };

    if (target === LotStatus.RUNNING && !lot.startedAt) {
      patch.startedAt = new Date();
    }

    if (target === LotStatus.COMPLETED || target === LotStatus.ABORTED) {
      patch.completedAt = new Date();
    }

    return patch;
  }

  private buildIdempotentPatch(
    lot: { startedAt: Date | null; completedAt: Date | null },
    target: LotStatus,
  ): { startedAt?: Date; completedAt?: Date } | null {
    if (target === LotStatus.RUNNING && !lot.startedAt) {
      return { startedAt: new Date() };
    }

    if ((target === LotStatus.COMPLETED || target === LotStatus.ABORTED) && !lot.completedAt) {
      return { completedAt: new Date() };
    }

    return null;
  }
}
